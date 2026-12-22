package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

func setup(t *testing.T, path string) (http.Handler, *Store) {
	t.Helper()
	s, err := OpenStore(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return newHandler(s, fstest.MapFS{"index.html": {Data: []byte("<title>app</title>")}}), s
}

func call(t *testing.T, h http.Handler, method, url, body string, want int, out any) {
	t.Helper()
	r := httptest.NewRequest(method, url, strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != want {
		t.Fatalf("%s %s = %d, want %d: %s", method, url, w.Code, want, w.Body)
	}
	if out != nil {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			t.Fatalf("%s %s: %v", method, url, err)
		}
	}
}

func TestCRUDAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub dir", "d.db")
	h, s := setup(t, path)

	var health map[string]string
	call(t, h, "GET", "/api/health", "", 200, &health)
	if health["status"] != "ok" {
		t.Fatalf("health = %v", health)
	}

	var list []DiagramSummary
	call(t, h, "GET", "/api/diagrams", "", 200, &list)
	if len(list) != 1 || !strings.Contains(list[0].Title, "Aqara") {
		t.Fatalf("expected the seed diagram, got %+v", list)
	}

	var d Diagram
	call(t, h, "POST", "/api/diagrams", `{"title":" A ","canvas_json":{"wires":[]}}`, 201, &d)
	if d.ID == "" || d.Title != "A" || string(d.CanvasJSON) != `{"wires":[]}` || d.UpdatedAt == "" {
		t.Fatalf("created %+v", d)
	}
	url := "/api/diagrams/" + d.ID
	call(t, h, "PUT", url, `{"title":"B","subtitle":"s","notes":"n","canvas_json":"{\"x\":1}"}`, 200, nil)
	call(t, h, "GET", url, "", 200, &d)
	if d.Title != "B" || d.Subtitle != "s" || d.Notes != "n" || string(d.CanvasJSON) != `{"x":1}` {
		t.Fatalf("updated %+v", d)
	}

	// Reopening keeps data and does not seed again.
	s.Close()
	h, _ = setup(t, path)
	call(t, h, "GET", "/api/diagrams", "", 200, &list)
	if len(list) != 2 || list[0].ID != d.ID {
		t.Fatalf("after reopen: %+v", list)
	}
	call(t, h, "DELETE", url, "", 204, nil)
	call(t, h, "GET", url, "", 404, nil)
	call(t, h, "PUT", url, `{"title":"B","canvas_json":{}}`, 404, nil)
	call(t, h, "DELETE", url, "", 404, nil)
}

func TestRejectsBadInput(t *testing.T) {
	h, _ := setup(t, filepath.Join(t.TempDir(), "d.db"))
	for _, body := range []string{
		``, `{`, `{"title":"","canvas_json":{}}`, `{"title":"x"}`, `{"title":"x","canvas_json":null}`,
		`{"title":"x","canvas_json":[]}`, `{"title":"x","canvas_json":"nope"}`, `{"title":"x","canvas_json":""}`,
	} {
		call(t, h, "POST", "/api/diagrams", body, 400, nil)
	}
	r := httptest.NewRequest("POST", "/api/diagrams", strings.NewReader(`{"title":"x","canvas_json":{}}`))
	r.Header.Set("Content-Type", "text/plain")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 415 {
		t.Fatalf("text/plain = %d, want 415", w.Code)
	}
	call(t, h, "GET", "/api/nope", "", 404, nil)
	call(t, h, "GET", "/", "", 200, nil)
}
