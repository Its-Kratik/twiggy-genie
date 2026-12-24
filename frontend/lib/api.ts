import type {
  AuthResponse,
  CartState,
  DietType,
  OrderPreview,
  OrderState,
  TokenUsage,
  ToolTraceItem,
  UserProfile,
} from "./types";

const configuredApiBase =
  process.env.NEXT_PUBLIC_API_BASE_URL !== undefined
    ? process.env.NEXT_PUBLIC_API_BASE_URL
    : process.env.NEXT_PUBLIC_API_URL;

export const API_BASE_URL = (
  configuredApiBase !== undefined ? configuredApiBase : "http://127.0.0.1:8000"
).replace(/\/$/, "");

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string") {
        detail = errBody.detail;
      } else if (errBody?.detail) {
        detail = JSON.stringify(errBody.detail);
      }
    } catch {
      // Ignore non-JSON error responses.
    }
    throw new ApiError(res.status, detail);
  }

  return (await res.json()) as T;
}

export function signup(payload: {
  email: string;
  password: string;
  address: string;
  city: string;
  diet: DietType;
  allergens: string[];
  budget: number;
}): Promise<AuthResponse> {
  return requestJson<AuthResponse>("/api/auth/signup", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function login(payload: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  return requestJson<AuthResponse>("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function createEvalSession(payload: {
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number;
}): Promise<AuthResponse> {
  const { token } = await requestJson<{ token: string }>("/api/eval/token", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const user = await fetchMe(token);
  return { token, user };
}

export function fetchMe(token: string): Promise<UserProfile> {
  return requestJson<UserProfile>("/api/auth/me", { method: "GET" }, token);
}

export function updateProfile(
  token: string,
  payload: {
    city?: string;
    address?: string;
    diet?: DietType;
    allergens?: string[];
    budget?: number;
  }
): Promise<UserProfile> {
  return requestJson<UserProfile>(
    "/api/auth/me",
    {
      method: "PATCH",
      body: JSON.stringify(payload),
    },
    token
  );
}

export function fetchCart(token: string): Promise<CartState> {
  return requestJson<CartState>("/api/cart", { method: "GET" }, token);
}

export function previewOrder(token: string): Promise<OrderPreview> {
  return requestJson<OrderPreview>(
    "/api/orders/preview",
    { method: "POST" },
    token
  );
}

export function placeOrder(
  token: string,
  confirmationId: string,
  highValueConfirmed: boolean
): Promise<OrderState> {
  return requestJson<OrderState>(
    "/api/orders",
    {
      method: "POST",
      body: JSON.stringify({
        confirmation_id: confirmationId,
        high_value_confirmed: highValueConfirmed,
      }),
    },
    token
  );
}

export function trackOrder(token: string, orderId: string): Promise<OrderState> {
  return requestJson<OrderState>(
    `/api/orders/${encodeURIComponent(orderId)}`,
    { method: "GET" },
    token
  );
}

export function cancelOrder(
  token: string,
  orderId: string
): Promise<OrderState> {
  return requestJson<OrderState>(
    `/api/orders/${encodeURIComponent(orderId)}/cancel`,
    { method: "POST" },
    token
  );
}

export interface StreamChatCallbacks {
  onToken: (text: string) => void;
  onTool: (item: ToolTraceItem) => void;
  onCart?: (cart: CartState) => void;
  onDone: (payload: {
    tool_trace: ToolTraceItem[];
    usage: TokenUsage;
    cart: CartState;
  }) => void;
}

export async function streamChat(
  token: string,
  message: string,
  history: Array<{ role: "user" | "assistant"; content: string }>,
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${API_BASE_URL}/api/chat/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, history }),
    signal,
  });

  if (!res.ok) {
    let detail = `Chat request failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (typeof errBody?.detail === "string") {
        detail = errBody.detail;
      }
    } catch {
      // Ignore parse error.
    }
    throw new ApiError(res.status, detail);
  }

  if (!res.body) {
    throw new Error("Streaming response body is empty.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const processFrame = (rawFrame: string) => {
    const frame = rawFrame.replace(/\r\n/g, "\n").trim();
    if (!frame) return;

    let eventName = "message";
    const dataLines: string[] = [];

    for (const line of frame.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join("\n");
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawData);
    } catch {
      return;
    }

    if (eventName === "token" && parsed && typeof parsed === "object") {
      const text = (parsed as { text?: unknown }).text;
      if (typeof text === "string") {
        callbacks.onToken(text);
      }
    } else if (
      (eventName === "tool" || eventName === "tool_result") &&
      parsed &&
      typeof parsed === "object"
    ) {
      callbacks.onTool(parsed as ToolTraceItem);
    } else if (eventName === "cart" && parsed && typeof parsed === "object") {
      callbacks.onCart?.(parsed as CartState);
    } else if (eventName === "done" && parsed && typeof parsed === "object") {
      const donePayload = parsed as {
        tool_trace?: ToolTraceItem[];
        usage?: TokenUsage;
        cart?: CartState;
      };
      if (donePayload.cart) {
        callbacks.onCart?.(donePayload.cart);
      }
      callbacks.onDone({
        tool_trace: donePayload.tool_trace ?? [],
        usage: donePayload.usage ?? {
          prompt_tokens: 0,
          completion_tokens: 0,
          total_tokens: 0,
        },
        cart: donePayload.cart ?? {
          restaurant_id: null,
          restaurant_name: null,
          items: [],
          total_amount: 0,
          eta_minutes: null,
          requires_high_value_reconfirm: false,
        },
      });
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    let boundaryIndex = buffer.indexOf("\n\n");
    while (boundaryIndex !== -1) {
      const frame = buffer.slice(0, boundaryIndex);
      buffer = buffer.slice(boundaryIndex + 2);
      processFrame(frame);
      boundaryIndex = buffer.indexOf("\n\n");
    }
  }

  if (buffer.trim()) {
    processFrame(buffer);
  }
}
