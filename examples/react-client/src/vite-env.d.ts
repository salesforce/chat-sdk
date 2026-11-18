/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SCRT_URL?: string;
  readonly VITE_ORG_ID?: string;
  readonly VITE_ES_DEVELOPER_NAME?: string;
  readonly VITE_PRIMARY_SECONDARY_DEMO?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
