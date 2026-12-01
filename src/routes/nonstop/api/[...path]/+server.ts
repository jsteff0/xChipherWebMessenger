import { json } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';
import { configured, matches, validSession, cookieName } from '$lib/server/nonstop/auth';
import { PgStore } from '$lib/server/nonstop/pg-store.js';
import { dispatch } from '$lib/server/nonstop/operations.js';
import type { RequestHandler } from './$types';
export const prerender = false;
export const config = { maxDuration: 30 };
let store: InstanceType<typeof PgStore> | undefined;
const handler: RequestHandler = async ({ request, cookies, params, url }) => {
  const headers = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' };
  if (!configured()) return json({ error: 'Nonstop2k ещё не настроен' }, { status: 503, headers });
  const authorization = request.headers.get('authorization');
  const bearer = authorization?.startsWith('Bearer ') && matches(authorization.slice(7));
  const browser = validSession(cookies.get(cookieName));
  const origin = request.headers.get('origin');
  if ((!bearer && !browser) || (origin && origin !== url.origin) || (!bearer && request.method !== 'GET' && origin !== url.origin)) return json({ error: 'Нет доступа' }, { status: 401, headers });
  try {
    if (Number(request.headers.get('content-length')) > 1000000) throw new Error('Слишком большой запрос');
    let args = {};
    if (request.method === 'POST') { const raw = await request.text(); if (raw.length > 1000000) throw new Error('Слишком большой запрос'); args = JSON.parse(raw); if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Некорректный запрос'); }
    store ??= PgStore.open(env.DATABASE_URL);
    return json(await dispatch(store, request.method, '/' + params.path, args), { headers });
  } catch (e) {
    const message = e instanceof Error && /^[А-Яа-яЁё]/.test(e.message) ? e.message : 'Ошибка очереди. Проверь базу и журнал сервера.';
    return json({ error: message }, { status: 400, headers });
  }
};
export const GET = handler;
export const POST = handler;
