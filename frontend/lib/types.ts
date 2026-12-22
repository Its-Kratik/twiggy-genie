export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export const SUPPORTED_CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export const SUPPORTED_ALLERGENS = [
  "peanut",
  "dairy",
  "gluten",
  "egg",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export interface UserProfile {
  id: number;
  email: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: DietType | string;
  allergens: string[];
  budget: number;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface CartItem {
  id: number | null;
  dish_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  quantity: number;
  line_total: number;
}

export interface CartState {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  total_amount: number;
  eta_minutes: number | null;
  requires_high_value_reconfirm: boolean;
}

export interface OrderSnapshotItem {
  dish_id: string;
  name: string;
  price: number;
  quantity: number;
  line_total: number;
}

export interface OrderPreview {
  confirmation_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderSnapshotItem[];
  total_amount: number;
  delivery_address: string;
  eta_minutes: number;
  requires_high_value_reconfirm: boolean;
  expires_at: string;
}

export interface OrderState {
  id: string;
  user_id: number;
  restaurant_id: string;
  items: OrderSnapshotItem[];
  total_amount: number;
  delivery_address: string;
  eta_minutes: number;
  status: string;
  created_at: string;
}

export interface ToolTraceItem {
  tool: string;
  arguments: Record<string, unknown>;
  result: unknown;
  is_error: boolean;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  toolTrace?: ToolTraceItem[];
  usage?: TokenUsage;
  isStreaming?: boolean;
}
