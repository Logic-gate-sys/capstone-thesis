package services

import (
	"app/internal/workers"
	"context"
	"log"
	"maps"
)

type EmitFunction func(eventType string, data any)

// StreamWorkerEvents reads raw JSONL events from worker, updates SQLite
// records correlated by job_id, and forwards normalized payloads to Wails.
func StreamWorkerEvents(
	ctx context.Context,
	eventCh <-chan workers.RawEvent,
	models *ModelService,
	datasets *DatasetService,
	experiments *ExperimentService,
	emit EmitFunction,
) {
	for {
		select {
		case <-ctx.Done():
			return
		case raw, ok := <-eventCh:
			if !ok {
				return
			}
			if raw == nil {
				continue
			}
			// extract payload from events
			payload := maps.Clone(raw)
			eventType, _ := payload["event"].(string)
			jobID, _ := payload["job_id"].(string)
			if jobID == "" {
				jobID = "unknown"
				payload["job_id"] = jobID
			}

			if models != nil {
				if err := models.ApplyWorkerEvent(eventType, jobID, payload); err != nil {
					log.Printf("apply worker event %q for job %q: %v", eventType, jobID, err)
				}
			}
			if datasets != nil {
				if err := datasets.ApplyWorkerEvent(eventType, jobID, payload); err != nil {
					log.Printf("apply dataset event %q for job %q: %v", eventType, jobID, err)
				}
			}
			if experiments != nil {
				if err := experiments.ApplyWorkerEvent(eventType, jobID, payload); err != nil {
					log.Printf("apply experiment event %q for job %q: %v", eventType, jobID, err)
				}
			}
			if emit != nil {
				emit("worker:event", payload)
			}
		}
	}
}
