/** Dedicated ports so the E2E run never collides with (or attaches to) dev instances on the
 * default ports (mock server 3001, Vite 5173). */
export const E2E_MOCK_SERVER_PORT = 3101;
export const E2E_APP_PORT = 5273;
export const E2E_MOCK_SERVER_URL = `http://localhost:${E2E_MOCK_SERVER_PORT}`;
export const E2E_APP_URL = `http://localhost:${E2E_APP_PORT}`;
/** Second Vite instance with `VITE_PRIMARY_SECONDARY_DEMO=true` (the opt-in product-catalog demo). */
export const E2E_DEMO_PORT = 5274;
export const E2E_DEMO_URL = `http://localhost:${E2E_DEMO_PORT}`;
