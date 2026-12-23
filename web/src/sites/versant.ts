// Our own server (server/src/api.rs): the itinerary catalogue, the mountain index, and what it fetches for
// the browser (avalanche bulletins, Camptocamp photos, BRouter profiles, Vorarlberg's wildlife zones).
import type { MultiPolygon, Polygon } from 'geojson';
import type { LngLat } from '../geo.ts';
import type { DocCard, Place, Ways } from '../types.ts';

/** What a request to the API can carry; an empty value (undefined, null, '') is left out of the address. */
export type ApiParams = Record<string, string | number | boolean | null | undefined>;

/** Asks the Versant API for JSON the caller knows the shape of; an HTTP error rejects with the server's message. */
export async function api<T = unknown>(path: string, params: ApiParams = {}, signal?: AbortSignal): Promise<T> {
  const url = new URL(path, location.origin);
  for (const [k, v] of Object.entries(params))
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  return answer<T>(await fetch(url, { signal }));
}

async function answer<T>(res: Response): Promise<T> {
  if (!res.ok)
    throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || `HTTP ${res.status}`);
  if (res.status === 204) return undefined as T;
  // A static host (Cloudflare Pages) answers /api/* with the page itself: say so instead of a JSON parse error.
  if (!res.headers.get('content-type')?.includes('json')) throw new Error('pas encore de serveur à cette adresse');
  return res.json() as Promise<T>;
}

/** What the Feedback sheet sends: the message, an email to answer to (may be empty), the page it was sent from. */
export interface Feedback {
  message: string;
  email: string;
  page: string;
}

/** A call that changes the roadmap, reads the inbox or signs the owner in or out. The browser sends the
 *  sign-in cookie itself (same origin, HttpOnly): the page never holds the token after it is typed. */
export async function owner<T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  return answer<T>(await fetch(path, init));
}

/** Sends a message to the people behind Versant; rejects with the server's reason. */
export async function sendFeedback(f: Feedback): Promise<void> {
  const body = JSON.stringify(f);
  await answer(await fetch('/api/feedback', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
}

/** A line for a route that has none, as the proposal form sends it (`LineForm` in api.rs). */
export interface ProposedLine {
  source: string;
  id: number;
  line: { type: 'MultiLineString'; coordinates: number[][][] };
  /** Drawn on the map, or brought from a GPS file. */
  drawn: boolean;
  author: string;
  email: string;
  link: string;
  note: string;
  agreed: boolean;
}

/** Sends a line for the owner to read before it shows on its route; rejects with the server's reason. */
export async function proposeLine(p: ProposedLine): Promise<void> {
  const body = JSON.stringify(p);
  await answer(await fetch('/api/lines', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
}

/** An outing or a route someone sends from their recording (`ContributionForm` in api.rs). */
export interface Contribution {
  kind: 'outing' | 'route';
  title: string;
  activity: string;
  day: string | null;
  text: string;
  condition: string;
  grade: string;
  line: { type: 'MultiLineString'; coordinates: number[][][] };
  top: LngLat;
  elevation_max: number | null;
  height_diff_up: number | null;
  author: string;
  email: string;
  agreed: boolean;
}

/** Sends it for the owner to read before it shows on the map, and gives its number; rejects with the server's reason. */
export async function contribute(c: Contribution): Promise<number> {
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(c) };
  return (await answer<{ id: number }>(await fetch('/api/contributions', init))).id;
}

/** What the owner made of it. */
export const contributionState = (id: number): Promise<'new' | 'accepted' | 'refused'> =>
  api<{ state: 'new' | 'accepted' | 'refused' }>(`/api/contributions/${id}`).then((c) => c.state);

/** One message of a conversation with the planning assistant. */
export interface Said {
  role: 'user' | 'assistant';
  content: string;
}

/** The planning assistant's answer: its words, and the cards of the itineraries it names. */
export interface Answer {
  text: string;
  docs: DocCard[];
}

/** Whether this browser may use the features that read with the model: a code the owner gave. */
export const hasAccess = (): Promise<boolean> => api<{ ai: boolean }>('/api/access').then((a) => a.ai);

/** Trades an access code for a cookie the page's scripts cannot read. */
export async function giveAccess(code: string): Promise<void> {
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) };
  return answer<void>(await fetch('/api/access', init));
}

/** Asks the planning assistant, with the conversation so far, where the map looks and its warning region. */
export async function askAssistant(
  body: {
    messages: Said[];
    lon: number;
    lat: number;
    region?: string;
    /** The itinerary open on the page, and what its safety section says of it. */
    about?: { ref: string; title: string; brief: string };
    /** The level the person states on its ground: 0 starting, 1 easy to 4 very hard. */
    level?: number;
  },
  signal?: AbortSignal,
): Promise<Answer> {
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal };
  return answer<Answer>(await fetch('/api/assistant', init));
}

/** What /api/places can be asked: text, a place to rank near, or one place by id. */
export interface PlaceQuery {
  q?: string;
  id?: string;
  lon?: number | string;
  lat?: number | string;
  bias?: number;
  limit?: number;
}

// The mountain index (/api/places): summits, passes, huts, lakes... by name, the best known and nearest first.
export function findPlaces(params: PlaceQuery, signal?: AbortSignal): Promise<Place[]> {
  return api<Place[]>('/api/places', { ...params }, signal);
}

/** A day out as /api/plan takes it: where it starts, where it goes (one is enough), and the activities, as
 *  Camptocamp names them, whose lines are wanted. */
export interface Trip {
  from?: LngLat | null;
  to?: LngLat | null;
  act?: string;
}

// The ways Camptocamp and Skitour hold for a trip, the one to look at first first.
export function findWays({ from, to, act }: Trip, signal?: AbortSignal): Promise<Ways> {
  const at = (p?: LngLat | null): string | undefined => p?.map((v) => v.toFixed(5)).join(',');
  return api<Ways>('/api/plan', { from: at(from), to: at(to), act }, signal);
}

/** A wildlife rest zone of Vorarlberg as VoGIS publishes it, passed on by our server (vogis.rs). */
export interface VorarlbergZone {
  name: string;
  /** From and to: "01.12.", "30.04", or words ("während der Fütterungsperiode"). */
  befristet_: string | null;
  befristet1: string | null;
}

/** Every rest zone of Vorarlberg, some fifty: VoGIS sends no cross-origin header, so our server asks it. */
export const vorarlbergZones = (
  signal?: AbortSignal,
): Promise<{ features: { geometry: Polygon | MultiPolygon | null; properties: VorarlbergZone }[] }> =>
  api('/api/wildlife/vorarlberg', {}, signal);
