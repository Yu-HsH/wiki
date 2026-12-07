import { useSyncExternalStore } from "react";

const snapshot = () => !document.hidden;
const subscribe = (listener) => {
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
};

export default function useDocumentVisible() {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
