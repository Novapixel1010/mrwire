package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

const schema = `
CREATE TABLE IF NOT EXISTS diagrams (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subtitle TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    canvas_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);`

// Timestamps are always read back through strftime so the API emits one
// format, including for rows inserted with SQLite's CURRENT_TIMESTAMP.
const (
	createdCol = `strftime('%Y-%m-%dT%H:%M:%fZ', created_at)`
	updatedCol = `strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)`
)

//go:embed seed.json
var seedJSON []byte

var errNotFound = errors.New("diagram not found")

type Store struct{ db *sql.DB }

// OpenStore opens (creating if needed) the database, applies the schema and
// seeds the example diagram when there are no diagrams.
func OpenStore(ctx context.Context, path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("create data directory: %w", err)
	}
	dsn := (&url.URL{Scheme: "file", Opaque: (&url.URL{Path: path}).EscapedPath()}).String() +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // SQLite has a single writer; keep access serialized.
	s := &Store{db: db}
	if _, err := db.ExecContext(ctx, schema); err != nil {
		db.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	if err := s.seedIfEmpty(ctx); err != nil {
		db.Close()
		return nil, fmt.Errorf("seed: %w", err)
	}
	return s, nil
}

func (s *Store) Close() error { return s.db.Close() }

func (s *Store) seedIfEmpty(ctx context.Context) error {
	var n int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM diagrams`).Scan(&n); err != nil || n > 0 {
		return err
	}
	var in DiagramInput
	if err := json.Unmarshal(seedJSON, &in); err != nil {
		return err
	}
	_, err := s.Create(ctx, in)
	return err
}

func (s *Store) List(ctx context.Context) ([]DiagramSummary, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT id, title, COALESCE(subtitle, ''), `+updatedCol+` FROM diagrams ORDER BY 4 DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []DiagramSummary{}
	for rows.Next() {
		var d DiagramSummary
		if err := rows.Scan(&d.ID, &d.Title, &d.Subtitle, &d.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *Store) Get(ctx context.Context, id string) (*Diagram, error) {
	var d Diagram
	var canvas string
	err := s.db.QueryRowContext(ctx,
		`SELECT id, title, COALESCE(subtitle, ''), COALESCE(notes, ''), canvas_json, `+createdCol+`, `+updatedCol+`
		 FROM diagrams WHERE id = ?`, id).
		Scan(&d.ID, &d.Title, &d.Subtitle, &d.Notes, &canvas, &d.CreatedAt, &d.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, errNotFound
	}
	if err != nil {
		return nil, err
	}
	d.CanvasJSON = json.RawMessage(canvas)
	return &d, nil
}

func (s *Store) Create(ctx context.Context, in DiagramInput) (*Diagram, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return nil, err
	}
	id, now := hex.EncodeToString(b), timestamp()
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO diagrams (id, title, subtitle, notes, canvas_json, created_at, updated_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id, in.Title, in.Subtitle, in.Notes, string(in.CanvasJSON), now, now); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

func (s *Store) Update(ctx context.Context, id string, in DiagramInput) (*Diagram, error) {
	res, err := s.db.ExecContext(ctx,
		`UPDATE diagrams SET title = ?, subtitle = ?, notes = ?, canvas_json = ?, updated_at = ? WHERE id = ?`,
		in.Title, in.Subtitle, in.Notes, string(in.CanvasJSON), timestamp(), id)
	if err := requireRow(res, err); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

func (s *Store) Delete(ctx context.Context, id string) error {
	return requireRow(s.db.ExecContext(ctx, `DELETE FROM diagrams WHERE id = ?`, id))
}

func requireRow(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return errNotFound
	}
	return err
}

func timestamp() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }
