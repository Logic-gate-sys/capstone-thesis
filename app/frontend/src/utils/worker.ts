import { WorkerEventPayload } from "../redux_store/store"

// Take worker emitted payload and format it into the app readable format 
export function unwrapWorkerPayload(raw: unknown): WorkerEventPayload | null {
  if (!raw || typeof raw !== 'object') return null
  const candidate =
    'data' in raw && raw.data && typeof raw.data === 'object' ? raw.data : raw
  return candidate as WorkerEventPayload
}