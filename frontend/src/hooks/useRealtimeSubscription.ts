import { useEffect, useRef } from "react";
import { realtimeClient, RealtimeTopic } from "../services/realtimeClient";

/**
 * Subscribes a page or widget to specific real-time entity topics.
 * Cleans up automatically on unmount without remounting components or resetting local filters.
 */
export function useRealtimeSubscription(
  topics: RealtimeTopic[],
  onEvent: () => void,
): void {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const topicsKey = topics.join(",");

  useEffect(() => {
    const topicList = topicsKey.split(",").filter(Boolean) as RealtimeTopic[];
    if (topicList.length === 0) return;
    return realtimeClient.subscribe(topicList, () => {
      onEventRef.current();
    });
  }, [topicsKey]);
}
