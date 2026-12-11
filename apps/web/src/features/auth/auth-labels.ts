import type { StatusTone } from "@/components/ui/status-tones";
import type { Role } from "./auth-constants";

export const ROLE_LABEL: Record<Role, string> = {
  admin: "Admin",
  viewer: "Viewer",
};

export const ROLE_TONE: Record<Role, StatusTone> = {
  admin: "healthy",
  viewer: "neutral",
};
