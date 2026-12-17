import "@fontsource-variable/geist";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { openLocalCopy } from "./sync/idb";
import { StoreProvider } from "./sync/react";
import { noPersistence, SyncStore } from "./sync/store";
import { registerServiceWorker } from "./update";

registerServiceWorker();

async function boot(): Promise<void> {
  // Load this device's copy first, so the app opens with everything already there.
  let store: SyncStore;
  try {
    const { snapshot, persistence } = await openLocalCopy();
    store = new SyncStore(persistence);
    store.hydrate(snapshot);
  } catch (error) {
    // Local storage unavailable (some private windows): work from the server alone.
    console.warn("josh-os: no local copy on this device", error);
    store = new SyncStore(noPersistence);
  }

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <StoreProvider store={store}>
        <App />
      </StoreProvider>
    </StrictMode>,
  );
}

if (location.pathname === "/phone-update") {
  void import("./views/PhoneUpdate").then(({ PhoneUpdate }) => {
    createRoot(document.getElementById("root")!).render(<PhoneUpdate />);
  });
} else {
  void boot();
}
