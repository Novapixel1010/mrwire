# 1. Frontend bundle
FROM node:20-alpine AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# 2. Static Go binary with the bundle embedded
FROM golang:1.22-alpine AS backend
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=frontend /src/backend/static ./static
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /mrwire .

# 3. Runtime
FROM alpine:3.20
RUN mkdir -p /data
COPY --from=backend /mrwire /usr/local/bin/mrwire
ENV DB_PATH=/data/diagrams.db
EXPOSE 8080
CMD ["mrwire"]
