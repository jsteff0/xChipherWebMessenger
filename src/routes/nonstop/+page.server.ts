import { fail, redirect } from '@sveltejs/kit';
import { dev } from '$app/environment';
import { configured, matches, session, validSession, cookieName } from '$lib/server/nonstop/auth';
import type { Actions, PageServerLoad } from './$types';
export const prerender = false;
export const load: PageServerLoad = ({ cookies, setHeaders }) => {
  setHeaders({ 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  return { configured: configured(), authenticated: validSession(cookies.get(cookieName)) };
};
export const actions: Actions = {
  login: async ({ request, cookies }) => {
    if (Number(request.headers.get('content-length')) > 2048) return fail(400, { error: 'Слишком большой запрос' });
    const form = await request.formData(), key = String(form.get('key') ?? '');
    if (key.length > 256 || !matches(key)) return fail(401, { error: 'Доступ не подтверждён' });
    cookies.set(cookieName, session(), { path: '/nonstop', httpOnly: true, secure: !dev, sameSite: 'strict', maxAge: 8 * 3600 });
    redirect(303, '/nonstop');
  },
  logout: async ({ cookies }) => { cookies.delete(cookieName, { path: '/nonstop' }); redirect(303, '/nonstop'); }
};
