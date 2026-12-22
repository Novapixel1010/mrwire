package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

const maxBodyBytes = 8 << 20

// static holds the compiled frontend (written by `npm run build`).
//
//go:embed all:static
var static embed.FS

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	store, err := OpenStore(ctx, env("DB_PATH", "/data/diagrams.db"))
	if err != nil {
		log.Fatalf("open database: %v", err)
	}
	defer store.Close()

	assets, err := fs.Sub(static, "static")
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{
		Addr:              ":" + env("PORT", "8080"),
		Handler:           newHandler(store, assets),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		srv.Shutdown(shutdown)
	}()
	log.Printf("mrwire listening on %s", srv.Addr)
	if err := srv.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Printf("server: %v", err)
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func newHandler(s *Store, assets fs.FS) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		if err := s.db.PingContext(r.Context()); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /api/diagrams", func(w http.ResponseWriter, r *http.Request) {
		list, err := s.List(r.Context())
		respond(w, http.StatusOK, list, err)
	})
	mux.HandleFunc("POST /api/diagrams", func(w http.ResponseWriter, r *http.Request) {
		if in, ok := readInput(w, r); ok {
			d, err := s.Create(r.Context(), in)
			respond(w, http.StatusCreated, d, err)
		}
	})
	mux.HandleFunc("GET /api/diagrams/{id}", func(w http.ResponseWriter, r *http.Request) {
		d, err := s.Get(r.Context(), r.PathValue("id"))
		respond(w, http.StatusOK, d, err)
	})
	mux.HandleFunc("PUT /api/diagrams/{id}", func(w http.ResponseWriter, r *http.Request) {
		if in, ok := readInput(w, r); ok {
			d, err := s.Update(r.Context(), r.PathValue("id"), in)
			respond(w, http.StatusOK, d, err)
		}
	})
	mux.HandleFunc("DELETE /api/diagrams/{id}", func(w http.ResponseWriter, r *http.Request) {
		if err := s.Delete(r.Context(), r.PathValue("id")); err != nil {
			fail(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		writeError(w, http.StatusNotFound, "no such endpoint")
	})
	mux.Handle("/", http.FileServerFS(assets))
	return mux
}

// readInput decodes and validates a request body, writing the error response
// itself when the body is unusable. Requiring application/json also forces a
// CORS preflight, so other websites cannot post into a self-hosted instance.
func readInput(w http.ResponseWriter, r *http.Request) (DiagramInput, bool) {
	var in DiagramInput
	if mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mt != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return in, false
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBodyBytes)).Decode(&in); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			writeError(w, http.StatusRequestEntityTooLarge, "diagram is too large")
		} else {
			writeError(w, http.StatusBadRequest, "invalid JSON body")
		}
		return in, false
	}
	in.Title = strings.TrimSpace(in.Title)
	if in.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return in, false
	}
	// Clients may also send the canvas as a JSON-encoded string.
	var encoded string
	if json.Unmarshal(in.CanvasJSON, &encoded) == nil {
		in.CanvasJSON = json.RawMessage(encoded)
	}
	in.CanvasJSON = bytes.TrimSpace(in.CanvasJSON)
	if !json.Valid(in.CanvasJSON) || in.CanvasJSON[0] != '{' {
		writeError(w, http.StatusBadRequest, "canvas_json must be a JSON object")
		return in, false
	}
	return in, true
}

func respond(w http.ResponseWriter, status int, v any, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, status, v)
}

func fail(w http.ResponseWriter, err error) {
	if errors.Is(err, errNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	log.Printf("internal error: %v", err)
	writeError(w, http.StatusInternalServerError, "internal error")
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Printf("write response: %v", err)
	}
}
