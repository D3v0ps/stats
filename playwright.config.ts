import { defineConfig, devices, type Project } from "@playwright/test";
import { resolveLocalSupabase } from "./e2e/helpers/local-supabase";
import { serverEnv } from "./e2e/helpers/server-env";

// Pinned to @playwright/test 1.63.0, the release that expects Chromium build 1243: the build
// preinstalled in the cloud environment (PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers).
//
// Local only: the suite resets a database, creates a user and records failed logins, so it
// always builds and starts the app itself against the local Supabase stack. See README
// "Tester från början till slut".
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = `http://localhost:${PORT}`;
const supabase = resolveLocalSupabase();

const SEED = /e2e[\\/]seed[\\/].+\.spec\.ts$/;
const LAST = /e2e[\\/]sist[\\/].+\.spec\.ts$/;
const laptop = { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 } };

/**
 * One upload spec (e2e/seed/<step>-*.spec.ts) as its own project. The specs build on each
 * other's data, so a failed step skips the steps that depend on it instead of failing them with
 * unrelated duplicate or drift errors.
 */
function seedStep(step: string, dependencies: string[]): Project {
  return {
    name: `seed-${step}`,
    testMatch: new RegExp(`e2e[\\\\/]seed[\\\\/]${step}-[^\\\\/]+\\.spec\\.ts$`),
    dependencies,
    timeout: 300_000,
    use: laptop,
  };
}

// The viewport projects read what the whole seed chain published.
const SEEDED = ["seed-c", "seed-e", "seed-f"];

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  // One database and one shared login user: tests must not run concurrently.
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    locale: "sv-SE",
    timezoneId: "Europe/Stockholm",
    // Numbers count up from 0 otherwise.
    contextOptions: { reducedMotion: "reduce" },
    trace: "retain-on-failure",
  },
  projects: [
    // Publish the fixtures through the real upload UI. A: timmar mapped by hand; B: duplicate,
    // drift and a replacing re-upload of A's month; D: SIE; C: every other dataset (its
    // customers extend A's catalog); E: undoes B's replace; F: the monthly file pack through
    // the built-in templates, in 2024 months of its own.
    seedStep("a", []),
    seedStep("b", ["seed-a"]),
    seedStep("d", ["seed-a"]),
    seedStep("c", ["seed-b", "seed-d"]),
    seedStep("e", ["seed-b", "seed-d"]),
    seedStep("f", ["seed-c", "seed-e"]),
    {
      name: "projektor",
      testIgnore: [SEED, LAST],
      dependencies: SEEDED,
      grepInvert: /@once/,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1920, height: 1080 } },
    },
    {
      name: "laptop",
      testIgnore: [SEED, LAST],
      dependencies: SEEDED,
      use: laptop,
    },
    {
      name: "mobil",
      testIgnore: [SEED, LAST],
      dependencies: SEEDED,
      grepInvert: /@once/,
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
    },
    // Logout everywhere and the password round trip end every session of the shared user.
    {
      name: "sist",
      testMatch: LAST,
      dependencies: ["projektor", "laptop", "mobil"],
      use: laptop,
    },
  ],
  webServer: {
    // NEXT_PUBLIC_* are inlined at build time, so .next is always rebuilt with the local values.
    command: `pnpm build && pnpm start -p ${PORT}`,
    url: `${BASE_URL}/logga-in`,
    reuseExistingServer: false,
    timeout: 400_000,
    env: serverEnv(supabase),
  },
});
