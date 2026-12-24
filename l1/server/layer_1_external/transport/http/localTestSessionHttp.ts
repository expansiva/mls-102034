/// <mls fileReference="_102034_/l1/server/layer_1_external/transport/http/localTestSessionHttp.ts" enhancement="_blank" />
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  getLocalTestConfig,
  type LocalTestAlias,
  type LocalTestConfig,
} from '/_102034_/l1/server/layer_1_external/config/localTestConfig.js';
import { readProjectsConfig } from '/_102034_/l1/server/layer_1_external/config/projectConfig.js';
import {
  isLocalTestRole,
  localTestRoleModules,
  type LocalTestRole,
  type LocalTestRoleModule,
} from '/_102034_/l1/server/layer_1_external/config/localTestRoles.js';
import {
  LOCAL_TEST_MAX_AGE_SEC,
  localTestCookieName,
  mintLocalTestCookie,
  readLocalTestCookie,
  type LocalTestCookiePersona,
} from '/_102034_/l1/server/layer_1_external/auth/localTestSession.js';
import { draftDataLang, type DraftDataLang } from '/_102034_/l1/server/layer_1_external/cbe/draftDataSource.js';

interface BenchText {
  title: string;
  banner: string;
  limit: string;
  leave: string;
  blocked: string;
  cacheFail: string;
  notChanged: string;
  current: string;
  none: string;
  allRoles: string;
  enter: string;
  autoTitle: string;
  autoHint: string;
  module: string;
  role: string;
  person: string;
  person1: string;
  person2: string;
  notFound: string;
  refused: string;
  rejected: string;
}

const TEXT: Record<DraftDataLang, BenchText> = {
  en: {
    title: 'Local test session',
    banner: 'Local test session',
    limit: 'One browser profile per user. Close other tabs of this origin before switching.',
    leave: 'Leave session',
    blocked: 'Close the other tabs of this origin, then try again.',
    cacheFail: 'Could not clear the local message cache. The session was not changed.',
    notChanged: 'The session was not changed.',
    current: 'Current session:',
    none: 'none',
    allRoles: "all of this person's roles",
    enter: 'Enter',
    autoTitle: 'automatic tests',
    autoHint: 'This person enters with all of their roles.',
    module: 'Module',
    role: 'Role',
    person: 'Person',
    person1: 'Person 1',
    person2: 'Person 2',
    notFound: 'Not found',
    refused: 'Refused',
    rejected: 'Rejected',
  },
  pt: {
    title: 'Sessão de teste local',
    banner: 'Sessão de teste local',
    limit: 'Um perfil de navegador por pessoa. Feche as outras abas desta origem antes de trocar.',
    leave: 'Sair da sessão',
    blocked: 'Feche as outras abas desta origem e tente de novo.',
    cacheFail: 'Não foi possível limpar o cache local de mensagens. A sessão não foi alterada.',
    notChanged: 'A sessão não foi alterada.',
    current: 'Sessão atual:',
    none: 'nenhuma',
    allRoles: 'todos os papéis da pessoa',
    enter: 'Entrar',
    autoTitle: 'testes automáticos',
    autoHint: 'Esta pessoa entra com todos os papéis dela.',
    module: 'Módulo',
    role: 'Papel',
    person: 'Pessoa',
    person1: 'Pessoa 1',
    person2: 'Pessoa 2',
    notFound: 'Não encontrado',
    refused: 'Recusado',
    rejected: 'Rejeitado',
  },
  es: {
    title: 'Sesión de prueba local',
    banner: 'Sesión de prueba local',
    limit: 'Un perfil de navegador por persona. Cierre las otras pestañas de este origen antes de cambiar.',
    leave: 'Salir de la sesión',
    blocked: 'Cierre las otras pestañas de este origen e intente de nuevo.',
    cacheFail: 'No se pudo limpiar la caché local de mensajes. La sesión no se cambió.',
    notChanged: 'La sesión no se cambió.',
    current: 'Sesión actual:',
    none: 'ninguna',
    allRoles: 'todos los papeles de la persona',
    enter: 'Entrar',
    autoTitle: 'pruebas automáticas',
    autoHint: 'Esta persona entra con todos sus papeles.',
    module: 'Módulo',
    role: 'Papel',
    person: 'Persona',
    person1: 'Persona 1',
    person2: 'Persona 2',
    notFound: 'No encontrado',
    refused: 'Denegado',
    rejected: 'Rechazado',
  },
};

const IDENTITY_HEADERS = [
  'name', 'x-name',
  'email', 'x-email',
  'sub', 'x-sub',
  'mdmid', 'x-mdm-id', 'x-person-mdm-id', 'personmdmid',
  'cmid', 'x-cm-id', 'x-cm-user-id',
];

type RolePersona = 'responsavel' | 'membro';

type SessionBody =
  | { kind: 'clear' }
  | { kind: 'alias'; persona: LocalTestAlias }
  | { kind: 'role'; persona: RolePersona; role: LocalTestRole }
  | 'bad';

interface PagePerson {
  alias: RolePersona;
  label: string;
  name: string;
}

interface PageData {
  alias: string;
  role: LocalTestRole | null;
  modules: LocalTestRoleModule[];
  people: PagePerson[];
  text: Pick<BenchText,
    'banner' | 'limit' | 'leave' | 'blocked' | 'cacheFail' | 'notChanged' | 'current' | 'none' | 'allRoles'
    | 'enter' | 'autoTitle' | 'autoHint' | 'module' | 'role' | 'person' | 'person1' | 'person2'>;
}

function headerValue(headers: FastifyRequest['headers'], name: string): string {
  const value = headers[name];
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' ? raw.trim() : '';
}

function hostOfOrigin(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (!url.port) return null;
    return `${url.hostname}:${url.port}`.toLowerCase();
  } catch {
    return null;
  }
}

function hostAllowed(host: string, state: LocalTestConfig): boolean {
  if (!host || host.includes(' ') || host.startsWith('[')) return false;
  return state.allowedOrigins.some((origin) => hostOfOrigin(origin) === host.toLowerCase());
}

/** Active bench on an allowed local host. Anything else is hidden (404). */
export function localTestBenchOrNull(host: string): LocalTestConfig | null {
  try {
    const state = getLocalTestConfig();
    if (!state.enabled || !hostAllowed(host, state)) return null;
    return state;
  } catch {
    return null;
  }
}

function secureRequest(request: FastifyRequest): boolean {
  return request.protocol === 'https';
}

/** Host-only cookie. No Domain attribute. Secure only when the request itself is HTTPS. */
export function localTestSetCookie(name: string, value: string, maxAge: number, secure: boolean): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function expiredLocalTestCookie(projectId: string, secure: boolean): string {
  return localTestSetCookie(localTestCookieName(projectId), '', 0, secure);
}

function send(reply: FastifyReply, status: 400 | 403 | 404, msg: string) {
  reply.status(status).header('cache-control', 'no-store');
  return { statusCode: status, msg };
}

function identitySupplied(request: FastifyRequest): boolean {
  if (request.url.includes('?')) return true;
  const query = request.query;
  if (query && typeof query === 'object' && Object.keys(query as object).length > 0) return true;
  return IDENTITY_HEADERS.some((name) => request.headers[name] !== undefined);
}

function sameKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const present = Object.keys(record);
  return present.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(record, key));
}

/** Three exact bodies: clear, alias, or one role. Any other shape is refused. */
function readSessionBody(body: unknown): SessionBody {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return 'bad';
  const record = body as Record<string, unknown>;
  if (sameKeys(record, ['persona'])) {
    if (record.persona === null) return { kind: 'clear' };
    if (record.persona === 'responsavel' || record.persona === 'membro' || record.persona === 'semPapel') {
      return { kind: 'alias', persona: record.persona };
    }
    return 'bad';
  }
  if (!sameKeys(record, ['persona', 'moduleId', 'actorId'])) return 'bad';
  if (record.persona !== 'responsavel' && record.persona !== 'membro') return 'bad';
  if (typeof record.moduleId !== 'string' || typeof record.actorId !== 'string') return 'bad';
  return { kind: 'role', persona: record.persona, role: { moduleId: record.moduleId, actorId: record.actorId } };
}

function releaseLists(role: LocalTestRole): boolean {
  try {
    return isLocalTestRole(readProjectsConfig(), role);
  } catch (error) {
    console.error(`[local-test] role config unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function modulesFor(state: LocalTestConfig): LocalTestRoleModule[] {
  try {
    return localTestRoleModules(readProjectsConfig(), state.roleNames);
  } catch (error) {
    console.error(`[local-test] role config unreadable: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

function currentPersona(request: FastifyRequest, state: LocalTestConfig): LocalTestCookiePersona | null {
  const cookie = headerValue(request.headers, 'cookie');
  const match = new RegExp(`(?:^|;\\s*)${localTestCookieName(state.projectId)}=([^;]*)`, 'u').exec(cookie);
  if (!match?.[1]) return null;
  let token = match[1];
  try {
    token = decodeURIComponent(token);
  } catch { /* keep raw */ }
  return readLocalTestCookie(token, state, headerValue(request.headers, 'host'), headerValue(request.headers, 'origin'));
}

/** JSON inside a script. `<` cannot close the tag. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</gu, '\\u003c');
}

function pageLang(request: FastifyRequest): DraftDataLang {
  return draftDataLang(headerValue(request.headers, 'accept-language'));
}

function selectorHtml(state: LocalTestConfig, persona: LocalTestCookiePersona | null, lang: DraftDataLang): string {
  const text = TEXT[lang];
  const data: PageData = {
    alias: persona?.alias ?? '',
    role: persona?.role ?? null,
    modules: modulesFor(state),
    people: [
      { alias: 'responsavel', label: text.person1, name: state.personas.responsavel.name },
      { alias: 'membro', label: text.person2, name: state.personas.membro.name },
    ],
    text: {
      banner: text.banner,
      limit: text.limit,
      leave: text.leave,
      blocked: text.blocked,
      cacheFail: text.cacheFail,
      notChanged: text.notChanged,
      current: text.current,
      none: text.none,
      allRoles: text.allRoles,
      enter: text.enter,
      autoTitle: text.autoTitle,
      autoHint: text.autoHint,
      module: text.module,
      role: text.role,
      person: text.person,
      person1: text.person1,
      person2: text.person2,
    },
  };
  return `<!DOCTYPE html>
<html lang="${lang}">
<head><meta charset="utf-8"><title>${text.title}</title><style>label { display: block }</style></head>
<body>
<p id="banner"></p>
<p id="current"></p>
<p id="limit"></p>
<p id="label-module"></p>
<select id="pick-module"></select>
<p id="label-role"></p>
<div id="pick-roles"></div>
<p id="label-person"></p>
<div id="pick-people">
<label><input type="radio" name="person" id="person-responsavel"> <span id="person-responsavel-label"></span> <span id="person-responsavel-name"></span></label>
<label><input type="radio" name="person" id="person-membro"> <span id="person-membro-label"></span> <span id="person-membro-name"></span></label>
</div>
<button type="button" id="pick-enter" disabled></button>
<p id="error"></p>
<button type="button" id="pick-none"></button>
<section id="auto">
<h2 id="auto-title"></h2>
<p id="auto-hint"></p>
<button type="button" id="pick-responsavel"></button>
<button type="button" id="pick-membro"></button>
<button type="button" id="pick-semPapel"></button>
</section>
<script>
(function () {
  var data = ${scriptJson(data)};
  var text = data.text;
  function byId(id) { return document.getElementById(id); }
  function moduleById(moduleId) {
    for (var i = 0; i < data.modules.length; i++) {
      if (data.modules[i].moduleId === moduleId) return data.modules[i];
    }
    return null;
  }
  function roleById(module, actorId) {
    for (var i = 0; i < module.roles.length; i++) {
      if (module.roles[i].actorId === actorId) return module.roles[i];
    }
    return null;
  }
  function personByAlias(alias) {
    for (var i = 0; i < data.people.length; i++) {
      if (data.people[i].alias === alias) return data.people[i];
    }
    return null;
  }
  function personText(alias) {
    var person = personByAlias(alias);
    return person ? person.label + ' ' + person.name : alias;
  }
  byId('banner').textContent = text.banner;
  byId('limit').textContent = text.limit;
  byId('label-module').textContent = text.module;
  byId('label-role').textContent = text.role;
  byId('label-person').textContent = text.person;
  byId('pick-enter').textContent = text.enter;
  byId('pick-none').textContent = text.leave;
  byId('auto-title').textContent = text.autoTitle;
  byId('auto-hint').textContent = text.autoHint;
  byId('pick-responsavel').textContent = 'responsavel';
  byId('pick-membro').textContent = 'membro';
  byId('pick-semPapel').textContent = 'semPapel';
  byId('person-responsavel-label').textContent = text.person1;
  byId('person-membro-label').textContent = text.person2;
  byId('person-responsavel-name').textContent = data.people[0].name;
  byId('person-membro-name').textContent = data.people[1].name;
  var sentence;
  if (!data.alias) sentence = text.none;
  else if (!data.role) sentence = text.allRoles + ' · ' + personText(data.alias);
  else {
    var shownModule = moduleById(data.role.moduleId);
    var shownRole = shownModule ? roleById(shownModule, data.role.actorId) : null;
    sentence = (shownModule ? shownModule.title : data.role.moduleId)
      + ' · ' + (shownRole ? shownRole.title : data.role.actorId)
      + ' · ' + personText(data.alias);
  }
  byId('current').textContent = text.current + ' ' + sentence;
  var chosenPerson = data.alias === 'membro' ? 'membro' : 'responsavel';
  byId('person-responsavel').checked = data.alias !== 'membro';
  byId('person-membro').checked = data.alias === 'membro';
  byId('person-responsavel').addEventListener('change', function () { chosenPerson = 'responsavel'; });
  byId('person-membro').addEventListener('change', function () { chosenPerson = 'membro'; });
  var chosenModule = data.role ? data.role.moduleId : (data.modules[0] ? data.modules[0].moduleId : '');
  var chosenRole = null;
  if (data.role) {
    var openModule = moduleById(data.role.moduleId);
    chosenRole = openModule ? roleById(openModule, data.role.actorId) : null;
  }
  function paint() {
    var select = byId('pick-module');
    select.value = chosenModule;
    if (typeof document.createElement === 'function') {
      select.textContent = '';
      for (var i = 0; i < data.modules.length; i++) {
        var option = document.createElement('option');
        option.value = data.modules[i].moduleId;
        option.textContent = data.modules[i].title;
        option.selected = data.modules[i].moduleId === chosenModule;
        select.appendChild(option);
      }
      var box = byId('pick-roles');
      box.textContent = '';
      var module = moduleById(chosenModule);
      var roles = module ? module.roles : [];
      for (var j = 0; j < roles.length; j++) {
        var role = roles[j];
        var label = document.createElement('label');
        var input = document.createElement('input');
        input.type = 'radio';
        input.name = 'role';
        input.value = role.actorId;
        input.checked = !!(chosenRole && chosenRole.actorId === role.actorId);
        input.addEventListener('change', onRole(role));
        var span = document.createElement('span');
        span.textContent = role.title;
        label.appendChild(input);
        label.appendChild(span);
        box.appendChild(label);
      }
    }
    byId('pick-enter').disabled = !chosenRole;
  }
  function onRole(role) {
    return function () {
      chosenRole = role;
      byId('pick-enter').disabled = false;
    };
  }
  byId('pick-module').addEventListener('change', function () {
    chosenModule = byId('pick-module').value;
    chosenRole = null;
    paint();
  });
  var CLEAR_MS = 3000;
  function clearCmCache() {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function finish(fn, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      }
      var timer = setTimeout(function () { finish(reject, new Error('timeout')); }, CLEAR_MS);
      var request;
      try { request = indexedDB.deleteDatabase('msgDB'); }
      catch (error) { finish(reject, error); return; }
      request.onblocked = function () { finish(reject, new Error('blocked')); };
      request.onerror = function () { finish(reject, new Error('error')); };
      request.onsuccess = function () {
        try {
          localStorage.removeItem('serviceCollabMessages');
          localStorage.removeItem('collabMessages_userId');
        } catch (error) { finish(reject, error); return; }
        finish(resolve, undefined);
      };
    });
  }
  async function post(body) {
    var error = byId('error');
    error.textContent = '';
    try { await clearCmCache(); }
    catch (failure) {
      error.textContent = failure && failure.message === 'blocked' ? text.blocked : text.cacheFail;
      return null;
    }
    var response = await fetch('/__test/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      error.textContent = text.notChanged;
      return null;
    }
    return response;
  }
  async function select(persona) {
    var ok = await post({ persona: persona });
    if (ok) location.assign('/');
  }
  async function selectRole(persona, moduleId, actorId, entry) {
    var ok = await post({ persona: persona, moduleId: moduleId, actorId: actorId });
    if (ok) location.assign(entry);
  }
  byId('pick-responsavel').addEventListener('click', function () { select('responsavel'); });
  byId('pick-membro').addEventListener('click', function () { select('membro'); });
  byId('pick-semPapel').addEventListener('click', function () { select('semPapel'); });
  byId('pick-none').addEventListener('click', function () { select(null); });
  byId('pick-enter').addEventListener('click', function () {
    if (!chosenRole) return;
    selectRole(chosenPerson, chosenModule, chosenRole.actorId, chosenRole.entry);
  });
  paint();
}());
</script>
</body>
</html>`;
}

export function registerLocalTestSessionRoutes(app: FastifyInstance): void {
  app.get('/__test/session', async (request, reply) => {
    const lang = pageLang(request);
    const state = localTestBenchOrNull(headerValue(request.headers, 'host'));
    if (!state) return send(reply, 404, TEXT[lang].notFound);
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
    return selectorHtml(state, currentPersona(request, state), lang);
  });

  app.post('/__test/session', async (request, reply) => {
    const lang = pageLang(request);
    const host = headerValue(request.headers, 'host');
    const state = localTestBenchOrNull(host);
    if (!state) return send(reply, 404, TEXT[lang].notFound);
    const origin = headerValue(request.headers, 'origin');
    if (!origin || !state.allowedOrigins.includes(origin) || hostOfOrigin(origin) !== host.toLowerCase()) {
      return send(reply, 403, TEXT[lang].refused);
    }
    if (identitySupplied(request)) return send(reply, 400, TEXT[lang].rejected);
    const parsed = readSessionBody(request.body);
    if (parsed === 'bad') return send(reply, 400, TEXT[lang].rejected);
    if (parsed.kind === 'alias' && !state.personas[parsed.persona]) return send(reply, 400, TEXT[lang].rejected);
    if (parsed.kind === 'role' && (!state.personas[parsed.persona] || !releaseLists(parsed.role))) {
      return send(reply, 400, TEXT[lang].rejected);
    }
    const secure = secureRequest(request);
    const header = parsed.kind === 'clear'
      ? expiredLocalTestCookie(state.projectId, secure)
      : localTestSetCookie(
        localTestCookieName(state.projectId),
        mintLocalTestCookie(parsed.persona, state, Date.now(), parsed.kind === 'role' ? parsed.role : undefined),
        LOCAL_TEST_MAX_AGE_SEC,
        secure,
      );
    reply.status(204).header('cache-control', 'no-store').header('set-cookie', header);
    return null;
  });
}
