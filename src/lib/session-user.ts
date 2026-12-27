import Cookies from "js-cookie";
import { useStore } from "@/store";
import type { User } from "@/types";

export function applySessionUser(
  next: User,
  options?: { onlyIfEmpty?: boolean },
): User {
  const { user: current, setUser } = useStore.getState();

  if (options?.onlyIfEmpty && current) {
    return current;
  }

  // The session has no favorites and is re-read on every window focus: keep the
  // list the profile already loaded for the same visitor.
  const merged =
    current && Number(current.id) === Number(next.id)
      ? { ...next, favorites: next.favorites ?? current.favorites }
      : next;

  if (next.token) {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("access_token", next.token);
    }
    Cookies.set("access_token", next.token);
  }
  setUser(merged);

  return merged;
}
