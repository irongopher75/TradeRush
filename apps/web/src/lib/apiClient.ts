import type { AiAskResponse, AiStatus, AuthRequest, Company, NameStatus, Session, Trade } from "@trade-rush/shared";
import { SERVER_URL } from "./serverUrl";

const REQUEST_TIMEOUT_MS = 10_000;
const UNREACHABLE = "Cannot reach the server. Check your connection.";

/** `status` is 0 when no usable answer came back. `message` is safe to show. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Venue wifi can leave a request hanging with no error of its own.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${SERVER_URL}${path}`, { ...init, signal: abort.signal });
    if (response.ok) return (await response.json()) as T;
    const body = await response.json().catch(() => null);
    throw new ApiError(response.status, body?.error ?? "Something went wrong. Try again.");
  } catch (error) {
    throw error instanceof ApiError ? error : new ApiError(0, UNREACHABLE);
  } finally {
    clearTimeout(timer);
  }
}

const post = <T>(path: string, body: unknown, token?: string) =>
  request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });

export const apiClient = {
  register: (credentials: AuthRequest) => post<Session>("/api/auth/register", credentials),
  login: (credentials: AuthRequest) => post<Session>("/api/auth/login", credentials),
  organizerLogin: (name: string, passphrase: string) =>
    post<Session>("/api/auth/organizer", { name, passphrase }),
  nameStatus: (name: string) =>
    request<NameStatus>(`/api/auth/name-status?teamName=${encodeURIComponent(name)}`),
  companies: (token: string) =>
    request<Company[]>("/api/companies", { headers: { Authorization: `Bearer ${token}` } }),
  trades: (token: string, stockId: string) =>
        request<Trade[]>(`/api/trades/${encodeURIComponent(stockId)}`, { headers: { Authorization: `Bearer ${token}` } }),
  aiStatus: (token: string) =>
    request<AiStatus>("/api/ai/status", { headers: { Authorization: `Bearer ${token}` } }),
  aiStart: (token: string) => post<AiStatus>("/api/ai/start", {}, token),
  aiAsk: (token: string, prompt: string) => post<AiAskResponse>("/api/ai/ask", { prompt }, token),
};
