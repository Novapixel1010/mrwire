package main

import "encoding/json"

// DiagramSummary is the list view of a saved diagram.
type DiagramSummary struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Subtitle  string `json:"subtitle"`
	UpdatedAt string `json:"updated_at"`
}

// Diagram is a full saved diagram. CanvasJSON is stored as TEXT and exchanged
// over the API as a nested JSON object.
type Diagram struct {
	ID         string          `json:"id"`
	Title      string          `json:"title"`
	Subtitle   string          `json:"subtitle"`
	Notes      string          `json:"notes"`
	CanvasJSON json.RawMessage `json:"canvas_json"`
	CreatedAt  string          `json:"created_at"`
	UpdatedAt  string          `json:"updated_at"`
}

// DiagramInput is the body accepted by POST and PUT.
type DiagramInput struct {
	Title      string          `json:"title"`
	Subtitle   string          `json:"subtitle"`
	Notes      string          `json:"notes"`
	CanvasJSON json.RawMessage `json:"canvas_json"`
}
