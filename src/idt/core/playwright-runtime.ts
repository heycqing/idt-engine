import path from 'node:path';
import { createRequire } from 'node:module';

export interface PlaywrightLocator {
  click(options?: { timeout?: number }): Promise<void>;
  fill(value: string, options?: { timeout?: number }): Promise<void>;
  check(options?: { timeout?: number }): Promise<void>;
  selectOption(values: string, options?: { timeout?: number }): Promise<void>;
  waitFor(options?: { state?: 'visible' | 'attached' | 'detached' | 'hidden'; timeout?: number }): Promise<void>;
  ariaSnapshot(): Promise<string>;
}

export interface PlaywrightRequest {
  url(): string;
  method(): string;
  resourceType(): string;
  isNavigationRequest(): boolean;
}

export interface PlaywrightResponse {
  url(): string;
  status(): number;
  request(): PlaywrightRequest;
}

export interface PlaywrightRoute {
  request(): PlaywrightRequest;
  abort(errorCode?: string): Promise<void>;
  fetch(options?: { maxRedirects?: number }): Promise<PlaywrightResponse>;
  fulfill(options: { response: PlaywrightResponse }): Promise<void>;
  continue(): Promise<void>;
}

export interface PlaywrightWebSocketRoute {
  close(options?: { code?: number; reason?: string }): Promise<void>;
}

export interface PlaywrightConsoleMessage {
  text(): string;
}

export interface PlaywrightPage {
  url(): string;
  goto(url: string): Promise<unknown>;
  evaluate<T = unknown>(pageFunction: string): Promise<T>;
  addInitScript(script: string): Promise<unknown>;
  getByText(text: string, options?: { exact?: boolean }): PlaywrightLocator;
  getByRole(role: any, options?: { name?: string; exact?: boolean }): PlaywrightLocator;
  locator(selector: string): PlaywrightLocator;
  waitForURL(url: RegExp, options?: { timeout?: number }): Promise<void>;
  on(event: 'response', listener: (response: PlaywrightResponse) => void): unknown;
  on(event: 'console', listener: (message: PlaywrightConsoleMessage) => void): unknown;
}

export interface PlaywrightBrowserContext {
  newPage(): Promise<PlaywrightPage>;
  route(url: string, handler: (route: PlaywrightRoute) => Promise<void> | void): Promise<void>;
  routeWebSocket(url: string, handler: (ws: PlaywrightWebSocketRoute) => Promise<void> | void): Promise<void>;
  close(): Promise<void>;
}

export interface PlaywrightBrowser {
  newContext(options?: {
    baseURL?: string;
    storageState?: string;
    serviceWorkers?: 'allow' | 'block';
  }): Promise<PlaywrightBrowserContext>;
  close(): Promise<void>;
}

export interface PlaywrightRuntime {
  chromium: {
    launch(options?: { headless?: boolean }): Promise<PlaywrightBrowser>;
  };
}

/** Resolve the browser runtime from the selected host, preferring Midscene's peer version. */
export function resolvePlaywrightRuntime(
  projectRoot: string,
  requireFrom: typeof createRequire = createRequire,
): PlaywrightRuntime {
  const hostRequire = requireFrom(path.join(path.resolve(projectRoot), 'package.json'));
  try {
    const midsceneEntry = hostRequire.resolve('@midscene/web/playwright');
    const midsceneRequire = requireFrom(midsceneEntry);
    return midsceneRequire('playwright') as PlaywrightRuntime;
  } catch {
    try {
      return hostRequire('playwright') as PlaywrightRuntime;
    } catch {
      try {
        const playwrightTestEntry = hostRequire.resolve('@playwright/test');
        const playwrightTestRequire = requireFrom(playwrightTestEntry);
        return playwrightTestRequire('playwright') as PlaywrightRuntime;
      } catch (error) {
        throw new Error(
          'Optional Playwright runtime is not installed; install "playwright" or "@playwright/test" to launch browsers.',
          { cause: error },
        );
      }
    }
  }
}
