import { useCallback, useEffect, useState } from "react";
import { fetchHealth, type HealthStatus } from "./api.js";

export interface HealthState {
  state: "checking" | "online" | "offline";
  health?: HealthStatus;
  checkedAt?: Date;
  message?: string;
}

/** Polls GET /api/health and exposes a compact connection state. */
export function useHealth(intervalMs = 15_000): HealthState {
  const [healthState, setHealthState] = useState<HealthState>({
    state: "checking",
  });

  const check = useCallback(async () => {
    try {
      const health = await fetchHealth();
      setHealthState({ state: "online", health, checkedAt: new Date() });
    } catch (error) {
      setHealthState({
        state: "offline",
        message: error instanceof Error ? error.message : String(error),
        checkedAt: new Date(),
      });
    }
  }, []);

  useEffect(() => {
    void check();
    const interval = setInterval(() => void check(), intervalMs);
    return () => clearInterval(interval);
  }, [check, intervalMs]);

  return healthState;
}
