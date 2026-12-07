"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/client";

const ENDPOINTS = { stats: "/api/dashboard/stats", charts: "/api/dashboard/charts", recent: "/api/dashboard/recent" };
const idle = { data: null, loading: true, error: "" };

/**
 * Loads the three dashboard endpoints independently, so one failing section does not blank the page.
 * Changing the range or calling refresh() reloads everything; old content stays visible meanwhile.
 */
export function useDashboardData({ range, from, to }) {
  const [state, setState] = useState({ stats: idle, charts: idle, recent: idle });
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);
  const requestId = useRef(0);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    const query = new URLSearchParams({ range });
    if (range === "custom") {
      query.set("from", from);
      query.set("to", to);
    }
    setRefreshing(true);

    const results = await Promise.all(
      Object.entries(ENDPOINTS).map(async ([name, url]) => {
        try {
          const data = await apiFetch(name === "recent" ? url : `${url}?${query}`);
          return [name, { data, loading: false, error: "" }];
        } catch (error) {
          return [name, { data: null, loading: false, error: error.message || "Request failed" }];
        }
      }),
    );
    if (id !== requestId.current) return; // a newer request replaced this one

    setState((previous) => Object.fromEntries(results.map(([name, next]) => [name, next.error && previous[name].data ? { ...previous[name], error: next.error, stale: true } : next])));
    setRefreshing(false);
    setUpdatedAt(new Date());
    return results.some(([, r]) => r.error) ? "partial" : "ok";
  }, [range, from, to]);

  useEffect(() => {
    load();
  }, [load]);

  return { ...state, refreshing, updatedAt, refresh: load };
}
