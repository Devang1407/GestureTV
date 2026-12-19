/// <reference types="vite/client" />

interface ImportMetaEnv {
  // Optional: a relay on another origin (default: the origin serving the app).
  readonly VITE_RELAY_URL?: string;
}
