# Gevekom Docmost — Anpassungen & Re-Integrations-Anleitung

Dieser Fork von [Docmost](https://github.com/docmost/docmost) enthält Gevekom-eigene
Anpassungen. Dieses Dokument listet **alle** Änderungen gegenüber dem Upstream auf,
damit sie bei einem künftigen Docmost-Update wieder eingespielt werden können.

**Aktueller Stand:** Upstream **v0.98.1** (v0.90.1 → v0.96.0 im Oktober 2026 per Neuauftrag, v0.96.0 → v0.97.0 am 29.10.2026 per Merge, v0.97.0 → v0.98.1 am 14.12.2026 per Merge).

## Update-Vorgehen (bewährt)

Docmost-Upgrades werden als **Rebase der Custom-Commits auf ein Upstream-Tag** gemacht,
nicht als Merge:

1. `git remote add upstream https://github.com/docmost/docmost.git` (einmalig)
2. `git fetch upstream --tags`
3. Neuen Branch vom Ziel-Tag: `git switch -c upgrade/vX.Y.Z vX.Y.Z`
4. Die unten gelisteten Änderungen neu auftragen (Cherry-Pick der Feature-Commits oder
   manuell anhand dieses Dokuments — bei größeren Upstream-Drifts ist manuell sicherer).
5. `pnpm install --frozen-lockfile` · `nx run server:build` · `nx run client:build`
6. Testen (siehe „Lokale Testumgebung" unten), dann Merge nach `main`.

**Kleine Upstream-Sprünge (seit v0.97.0 bewährt):** Basiert `main` sauber auf dem
vorherigen Upstream-Tag (Fork-Diff = `git diff vALT main`), reicht
`git switch -c upgrade/vX.Y.Z main && git merge vX.Y.Z`. Die Konflikte zeigen genau die
betroffenen Touch-Points; danach pro Touch-Point-Datei prüfen, dass der Fork-Diff gleich
groß geblieben ist (`git diff vALT main -- f` vs. `git diff vX.Y.Z -- f`). Zusätzlich
**ohne Textkonflikt** prüfen: entfernte/ersetzte Dependencies (`apps/server/package.json`),
neue Upstream-Stellen, die `getAppUrl()`/`getWorkspaceUrl()` nutzen (Multi-Host B9), und
neue Lizenz-Gates.

**Stolpersteine (Upgrades auf v0.96.0 / v0.97.0 / v0.98.1):**
- Das lokale Tag `v0.90.1` ist **unser eigenes** Release-Tag (zeigt auf Fork-Code), nicht
  das Upstream-Tag. Upstream-Drift immer gegen den echten Upstream-Commit diffen
  (`git ls-remote upstream 'v*'`), sonst erscheinen eigene Änderungen als Upstream-Löschungen.
  Eigene Release-Tags daher künftig mit Suffix (`v0.96.0-1`, …) vergeben.
- Für `tsc --noEmit` (z. B. in Worktrees) zuerst `packages/editor-ext` und
  `packages/base-formula` bauen, sonst hunderte Schein-Fehler. Ist `pnpm` nicht im PATH:
  `corepack pnpm` — `nx` ruft aber selbst `pnpm` auf und scheitert dann still (veraltetes
  `dist/`); Abhilfe: `corepack enable --install-directory <dir> pnpm` und `<dir>` in den PATH.
  Bei veraltetem `editor-ext`-Build `packages/editor-ext/dist` löschen (stale `tsbuildinfo`).
- Vorbestehende Upstream-Spec-Fehler (Stand v0.98.1, nicht von uns): 12 Boilerplate-Specs
  („should be defined" ohne DI-Setup) und `workspace.service.spec.ts` (falsche
  Konstruktor-Arity). Alle übrigen Server-Specs müssen grün sein. Ausnahme lokal:
  `multipart.utils.spec.ts` (2 Tests) scheitert unter Node 24 — Upstream baut seit v0.98 mit
  **Node 26** (`Dockerfile`), dort erwartet. Gelegentlich stirbt ein Jest-Worker mit
  `SIGSEGV` („Test suite failed to run") — Flake, Suite einzeln wiederholen.
  Die Client-Tests (`vitest`) starten unter Node 24 gar nicht (`bad option: --no-webstorage`)
  und hängen dann — sie brauchen Node ≥ 25 (lokal per nvm installieren).
- Seit v0.98 liefert Upstream viele **Specs, die Services positionell konstruieren**
  (`new PageController(...)`, `new TrashCleanupService(...)`, `new SpaceService(...)`,
  `new ExportService(...)`). Wo wir Konstruktor-Parameter ergänzt oder Repo-Methoden
  nutzen, müssen diese Specs mitgezogen werden (siehe „Spec-Touch-Points" unten) — sonst
  `TS2554` bzw. `... is not a function`.
- **pnpm 12** (`packageManager: pnpm@12.21.0`): ohne globales pnpm
  `corepack enable --install-directory <dir> pnpm`, `<dir>` in den PATH. Der Lockfile
  blieb beim Merge konfliktfrei (= Upstream), `pnpm install --frozen-lockfile` reicht.
- `de-DE/translation.json` konfligiert bei jedem Upgrade (wir ergänzen Schlüssel am Ende).
  Auflösung per JSON-Merge: Upstream-Datei als Basis, alle von uns gegenüber dem alten Tag
  geänderten/ergänzten Schlüssel darüberlegen (unsere Formulierung gewinnt), Upstream-
  Löschungen übernehmen.
- **Upstream übernimmt Features, die wir nachgebaut haben** (v0.97.0: A4, v0.98.1: B7
  Resolve Comments). Bei Konflikten in Feature-Dateien immer erst prüfen, ob Upstream die
  Funktion jetzt selbst im Kern hat — dann Upstream nehmen und nur Härtungen behalten.
- **Migrations-Reihenfolge:** Upstream liefert u. U. Migrationen mit **älterem**
  Zeitstempel als unsere bereits produktiv gelaufenen (z. B. `20260529-bases` /
  `20260620-personal-spaces` vs. unser `20260701-webhooks`). Deshalb ist in beiden
  Migrator-Instanzen `allowUnorderedMigrations: true` gesetzt
  (`database/migrate.ts`, `database/services/migration.service.ts`) — Touch-Point!
  Unsere Migrationsdateien **nie umbenennen** (sie stehen in `kysely_migration`).
  Migrationen laufen beim Serverstart nur mit `NODE_ENV=production`.

> Alle EE-Nachbauten sind **Clean-Room**: eigener Code im AGPL-Kern, **kein**
> Enterprise-Code (`apps/*/src/ee/`) kopiert. Der Server-EE-Code ist ohnehin nicht im
> öffentlichen Repo; der Client-EE-Code ist lizenzpflichtig und wird bewusst nicht genutzt.

---

## A) Ursprüngliche Fork-Anpassungen

| # | Feature | Dateien |
|---|---------|---------|
| A1 | **Export `nozip`-Flag** — liefert Seitenbaum als JSON statt ZIP | `apps/server/src/integrations/export/export.controller.ts`, `export.service.ts` (Zweig `type: 'json'` + `buildTreeWithMetadata`) |
| A2 | **Share-Button aus Seiten-Kopfzeile entfernt** | `apps/client/src/features/page/components/header/page-header-menu.tsx` (Entfernung von `PageShareModal` + Import aus `@/ee/page-permission`) |
| A3 | ~~**`authToken` automatisch aus Browser-URL entfernen**~~ — **entfernt 21.12.2026**: Der HAProxy-Weg (`docmost-login.html` → `?authToken=`) ist abgeschaltet, die Anmeldung läuft über OIDC (B11/B12). `App.tsx` entspricht hier wieder Upstream. | ~~`apps/client/src/App.tsx`~~ |
| A4 | ~~**Deep-Link-Erhalt bei Login-Redirect** (search + hash)~~ — seit v0.97.0 nativ in Upstream, kein Touch-Point mehr | ~~`apps/client/src/lib/api-client.ts`~~ |
| A5 | **Dockerfile Build-Heap** `NODE_OPTIONS=--max-old-space-size=8192` in der builder-Stage | `Dockerfile` |
| A6 | **docker-compose**: eigenes Image `docmost-gevekom:0.98.1`, Postgres auf `17-alpine` gepinnt; DB-Volume auf `/var/lib/postgresql/data` (Upstreams `/var/lib/postgresql` ist das PG-18-Layout und landete bei PG 17 in einem anonymen Volume) | `docker-compose.yml` |
| A7 | **Export nur für Bearbeiter** — Viewer dürfen Seiten/Spaces nicht exportieren. `POST /pages/export` (inkl. `nozip`) prüft `validateCanEdit` statt `validateCanView` (berücksichtigt auch Seitenberechtigungen); `filterEditablePagesForExport()` entfernt nur lesbare Unterseiten samt Teilbaum. Space-Export war bereits auf Space-Admins beschränkt. UI: „Export" im Seitenmenü nur ohne `readOnly`, „Export page" im Baum nur bei Bearbeitungsrecht, „Export space" in der Sidebar nur für Space-Admins (`canExportSpace`). Seit v0.98.1 zusätzlich Upstreams **Export-Sperre** (`validateCanExport`, Workspace-/Space-Setting `export.disabled`): Server prüft `validateCanEdit` **und** `validateCanExport`; im Client umschließt unser Rechte-Check Upstreams `Tooltip`/`exportDisabled`-Menüeintrag. Das Setzen der Sperre (`disableExport`, `Feature.EXPORT_CONTROLS`) bleibt lizenz-gegated (nicht nachgebaut). Der `nozip`-JSON-Baum (A1) nutzt seit v0.98.1 dieselbe Content-Pipeline wie der Einzelseiten-Export (`turnPageMentionsToLinks` mit `userId`/Rechten + `applyCurrentUserNames`), da `exportPage()` Mentions nicht mehr selbst umwandelt. **Service-Accounts** für den JSON-Export brauchen Bearbeitungsrechte. MCP `get_page` bleibt für Viewer bewusst erlaubt (Entscheidung 19.10.2026). | `integrations/export/export.controller.ts`, `export.service.ts`; Client: `page-header-menu.tsx`, `space-tree-node-menu.tsx`, `space-sidebar.tsx` |

> Hinweis A4: Seit v0.97.0 erhält Upstreams `redirectToLogin` selbst `search + hash`
> (für Kommentar-Deep-Links) — unser Touch-Point in `api-client.ts` entfällt, die Datei
> entspricht wieder Upstream. Das Verhalten (Deep-Link inkl. Anker nach Login) bleibt.
>
> Hinweis A4 (alt): Der frühere Cookie-basierte `originalPage`-Redirect wurde **entfernt** — er
> ist im HAProxy-SSO-Flow redundant (der Proxy übernimmt „zurück zur Originalseite" via
> `?redirect=%[url]`), und v0.90.1 hat den Redirect nativ inkl. Open-Redirect-Schutz.

---

## B) Nachgebaute Enterprise-Features (Clean-Room)

Muster jedes Features: **neue, in sich geschlossene Dateien** + wenige **Touch-Points**
in Kern-Dateien (die beim Upgrade überschrieben werden und neu aufgetragen werden müssen).

### B1) API-Keys

**Server — neue Dateien:**
- `apps/server/src/core/api-key/` (`api-key.controller.ts`, `api-key.service.ts`, `api-key.module.ts`, `dto/api-key.dto.ts`)
- `apps/server/src/database/repos/api-key/api-key.repo.ts`

**Server — Touch-Points (neu auftragen):**
- `core/core.module.ts`: `ApiKeyModule` in `imports`
- `database/database.module.ts`: `ApiKeyRepo` in `providers` **und** `exports`
- `core/auth/strategies/jwt.strategy.ts`: `validateApiKey()` nutzt Kern-`ApiKeyService` (`moduleRef.get(ApiKeyService)`) statt des EE-`require`
- ~~`token.service.ts`: `generateApiKeyToken()`~~ — seit v0.96.0 entfällt dieser Touch-Point, Upstreams `TokenService.generateApiToken()` wird genutzt

**Client — neue Dateien:**
- `apps/client/src/features/api-key/` (service, queries, types, `components/create-api-key-modal.tsx`, `components/api-key-list.tsx`)
- `apps/client/src/pages/settings/account/user-api-keys.tsx`, `pages/settings/workspace/workspace-api-keys.tsx`

**Client — Touch-Points:**
- `App.tsx`: Importe `UserApiKeys`/`WorkspaceApiKeys` zeigen auf `@/pages/settings/...` statt `@/ee/api-key/...`
- `components/settings/settings-sidebar.tsx`: `feature: Feature.API_KEYS` bei den Einträgen „API keys" und „API management" entfernt
- `components/settings/settings-queries.tsx`: Prefetch nutzt unseren API-Key-Service statt `@/ee/api-key`

**Scopes (seit v0.98.1, wichtig!):** Upstreams `JwtAuthGuard` erzwingt API-Key-Scopes über
`user.apiKey.scopes` — Keys ohne `write` dürfen nur `@ApiKeyScope('read')`-Routen, Keys ohne
`scopes` im Auth-Ergebnis **gar nichts** (403). Unser `ApiKeyService.validateApiKey()` liefert
deshalb `apiKey: { id, scopes }` aus der neuen Spalte `api_keys.scopes` (Upstream-Migration
`20261111T205255-api-key-scopes`, Default `["read","write"]`; `api-key.repo.ts` selektiert sie).
Eine UI zum Anlegen reiner Lese-Keys haben wir (noch) nicht — alle Keys sind read+write.

**Modell:** API-Key = langlebiger `api_key`-JWT (läuft zu `expiresAt` ab, sonst nach 3650 Tagen); Ablauf/Widerruf werden DB-seitig (Tabelle `api_keys`, Soft-Delete) in `JwtStrategy` erzwungen.
Seit v0.96.0: Key-Verwaltung nur per Browser-Session (`@RequireSessionAuth`, mit API-Key → 403); `settings.api.restrictToAdmins` wird durchgesetzt (Setter bleibt lizenz-gegated); Audit-Events `api_key.created/updated/deleted`, Requests per Key haben `actorType = api_key`.

### B2) Page-Permissions

Backend-Enforcement liegt **bereits im Kern** (`PagePermissionRepo`, `PageAccessService`,
Filterung in Suche/Export/Favoriten). Nachgebaut wurde nur die **Management-API + UI**.

**Server — neue Dateien:**
- `apps/server/src/core/page/page-permission/` (`page-permission.controller.ts`, `page-permission.service.ts`, `page-permission.module.ts`, `dto/page-permission.dto.ts`)

**Server — Touch-Points:**
- `core/core.module.ts`: `PagePermissionModule` in `imports`
- `page-permission.service.ts`: schreibt Audit-Events (`page.restricted`, `page.restriction_removed`, `page.permission_added`, `page.permission_removed`, seit v0.96.0 auch `page.permission_role_changed`) via `AUDIT_SERVICE`

**Client — neue Dateien:**
- `apps/client/src/features/page-permission/` (service, queries, types, `components/page-permission-modal.tsx`)

**Client — Touch-Points:**
- `features/page/components/header/page-header-menu.tsx`: Menüpunkt „Permissions" (Icon `IconLock`) + `PagePermissionModal` eingebunden

**Routen:** `POST /pages/(permission-info|permissions|restrict|remove-restriction|add-permission|update-permission|remove-permission)`. Mutationen sind über `PageAccessService.validateCanEdit` abgesichert; Last-Writer-Guard verhindert Aussperren.

### B3) Audit Log

Der Kern emittiert Audit-Events bereits überall, verwirft sie aber via `NoopAuditService`.
Nachgebaut: echter Persistenz-Service + List-API + UI.

**Server — neue Dateien:**
- `apps/server/src/integrations/audit/` (`audit.repo.ts`, `audit-log.service.ts`, `audit.controller.ts`, `audit-log.module.ts`)

**Server — Touch-Points:**
- `app.module.ts`: `AuditLogModule` statt `NoopAuditModule` (Import **und** `imports`-Array). Seit v0.96.0 im Slot `...(enterpriseModules.length > 0 ? [] : [AuditLogModule])`

**Client — neue Dateien:**
- `apps/client/src/features/audit/` (service, query, types)
- `apps/client/src/pages/settings/workspace/audit-logs.tsx`

**Client — Touch-Points:**
- `App.tsx`: lazy-Import `AuditLogs` zeigt auf `@/pages/settings/...` statt `@/ee/audit/...`; Upstream-Routen `audit/siem` und `siem` leiten auf `/settings/audit` um (SIEM ist EE)
- `components/settings/settings-queries.tsx`: `prefetchAuditLogs` nutzt unseren Service (Infinite-Query, Key `["audit-logs", {}]`)
- `components/settings/settings-sidebar.tsx`: `feature: Feature.AUDIT_LOGS` entfernt; Label wieder „Audit log" (Upstream: „Audit logs & SIEM"), Prefetch-`case` angepasst (seit v0.98.1 steht der Eintrag hinter „Integrations", `env: "selfhosted"` hat Upstream entfernt)

Seit v0.96.0 wird zusätzlich `audit.user_agent` gespeichert (Spalte aus Upstream-Migration `siem-destinations`), in der CSV-Spalte „User Agent" exportiert und als Tooltip an der IP angezeigt. Upstreams `EXCLUDED_AUDIT_EVENTS` wird von unserem Service **nicht** angewandt — wir protokollieren bewusst auch `page.created`, `comment.*` usw.

**Route:** `POST /audit` (nur Workspace-Owner/Admin). `AuditLogService` liest workspace/actor/ip aus dem CLS-`AuditContext`.

**Erweiterungen (Seiten-Nachvollziehbarkeit):** Neue Events `page.moved` (Parent-Wechsel), `page.purged` (Auto-Loeschung durch `TrashCleanupService`, Actor=System, mit Grund/Retention), `page.updated` (Titelaenderung). Reiche Metadaten via `PageAuditService` (`page/services/page-audit.service.ts`): Titel, slugId, spaceId+spaceName, parentPageId, Breadcrumb-Pfad und bei Trash/Delete/Purge die Kaskaden-Descendants (Snapshot VOR dem Loeschen). Space-Delete loggt `pageCount` — seit v0.98.1 (Space-Papierkorb) sowohl bei `space.trashed` (`trashSpace`) als auch bei `space.deleted` (`permanentlyDeleteSpace`, auch beim System-Purge neben `reason`). Audit-Liste/Export akzeptieren Filter `event`/`resourceType`/`resourceId` (`audit/dto/audit-query.dto.ts`); die UI hat Resource-Typ-Filter, pro-Zeile "alle Ereignisse zu dieser Ressource" (klickbar) und eine Details-Spalte.

### B4) Space Settings → Security

Backend (DTO, `space.service` schreibt `settings.sharing.disabled` /
`settings.comments.allowViewerComments`, Enforcement in `page-access.service` /
Share-Logik) sowie der Security-**Tab** liegen bereits im Kern. Der Tab ist nur an
Space-Admin gebunden (kein Feature-Flag). Nachgebaut wurden nur die zwei Toggles
(waren im EE ausgegraut) **und** die Entfernung eines Lizenz-Gates im Kern-Backend.

**Server — Touch-Point (wichtig!):**
- `core/space/services/space.service.ts` → `updateSpace()`: die Lizenz-Checks für
  `disablePublicSharing` / `allowViewerComments` (`licenseCheckService.hasFeature(... SECURITY_SETTINGS / VIEWER_COMMENTS ...)` → `ForbiddenException('This feature requires a valid license')`) wurden **entfernt**. Ohne diese Entfernung liefert `/spaces/update` für diese Felder 403. Der seit v0.98.1 im selben Block sitzende Check für `disableExport` (`Feature.EXPORT_CONTROLS`) bleibt bestehen (Export-Sperre nicht nachgebaut).

**Client — neue Dateien:**
- `apps/client/src/features/space/components/security/space-public-sharing-toggle.tsx`
- `apps/client/src/features/space/components/security/space-viewer-comments-toggle.tsx`
  (Clean-Room-Kopien ohne `useHasFeature`-Gate)

**Client — Touch-Point:**
- `features/space/components/space-security-settings.tsx`: Importe zeigen auf die neuen
  Toggles unter `@/features/space/components/security/` statt `@/ee/security/components/`
  (Upstreams `SpaceExportToggle` seit v0.98.1 bleibt der EE-Import — lizenz-gegated)

### B5) Page-Verifications (voller Approval-Workflow)

DB-Tabellen (`page_verifications`, `page_verifiers`) + der Kern-Notification-Service
(`verification.notification.ts`, verarbeitet Queue-Jobs) liegen im Kern. Nachgebaut:
Repo, Service (Status-Statemachine), Controller. Der periodische Ablauf-Reconcile
hängt an einem EE-Scheduler → Ablauf-Status wird stattdessen beim Lesen aus `expires_at`
abgeleitet (Schwelle 14 Tage); Ablauf-**Benachrichtigungen** per Cron sind nicht dabei.

**Statusfluss:** `expiring`-Typ: (none) → `verified` → abgeleitet `expiring`/`expired`.
`qms`-Typ: `draft` → `in_approval` (submit) → `approved` (verify) bzw. zurück zu `draft`
(reject) → `obsolete`. Seit 14.12.2026 heißt der QMS-Endstatus wie im Kern `approved`
(vorher `verified`; Datenmigration `20261214T120000-qms-approved-status`).

**Server — neue Dateien:**
- `apps/server/src/core/page/page-verification/` (controller, service, module, dto)
- `apps/server/src/database/repos/page/page-verification.repo.ts`

**Server — Touch-Points:**
- `core/core.module.ts`: `PageVerificationModule` in `imports`
- `database/database.module.ts`: `PageVerificationRepo` in `providers` **und** `exports`

**Routen:** `POST /pages/(verification-info|create-verification|update-verification|delete-verification|verify|submit-for-approval|reject-approval|mark-obsolete|verifications)`. Interaktive Notifications (verified / approval-requested / -rejected) werden in die `NOTIFICATION_QUEUE` eingereiht (Kern-Prozessor verarbeitet sie).

**Client — neue Dateien:**
- `apps/client/src/features/page-verification/` (service, queries, types, `components/page-verification-modal.tsx`, `components/page-verification-badge.tsx`)
- `apps/client/src/pages/settings/workspace/verified-pages.tsx`

**Client — Touch-Points:**
- `features/page/components/header/page-header-menu.tsx`: nur der Import-Pfad `@/ee/page-verification` → `@/features/page-verification` (unser `index.ts` exportiert `PageVerificationModal`, `PageVerificationBadge`, `PageVerificationMenuItem` unter denselben Namen wie EE)
- `features/editor/full-editor.tsx`: der **Shield-Badge an der Byline** — Import `PageVerificationBadge` zeigt auf `@/features/page-verification` statt `@/ee/page-verification` (die EE-Badge war lizenz-gegated → „Available with a paid license"). Die seit v0.98.1 im selben Import stehenden Upstream-Hooks `usePageEditMode`/`usePageEditLockSync` bleiben aus `@/ee/page-verification` (wie in `page-editor.tsx`, `title-editor.tsx`, `page-state-pref.tsx`, `page.tsx`, `page-loading.tsx`): ohne Entitlement `PAGE_VERIFICATION` sind sie reine Durchreicher (kein Edit-Lock).
- `App.tsx`: lazy-Import `VerifiedPages` zeigt auf `@/pages/settings/...` statt `@/ee/page-verification/...`
- `components/settings/settings-queries.tsx`: `prefetchVerifiedPages` nutzt unser `getVerifications` (Key `["page-verifications", undefined]`)
- `components/settings/settings-sidebar.tsx`: `feature: Feature.PAGE_VERIFICATION` beim Eintrag „Verified pages" entfernt

**Zusammenspiel mit dem Kern (seit v0.98.1):** Upstream hat Teile der Verifizierung in den
Kern geholt — Migration `20261109T163042-page-verification-updates` (`invalidated_at`,
`invalidated_by_id`, `verified_history_id`, `rejected_history_id`) und
`core/page/verification/PageVerificationInvalidationService`, den die Collab-Persistenz bei
**jeder inhaltlichen Bearbeitung** aufruft (nicht lizenz-gegated): `expiring`-Verifizierungen
bekommen `invalidated_at`, QMS-Seiten `in_approval`/`approved` fallen auf `draft` zurück.
Unser Service wertet `invalidatedAt` als `expired` (`deriveStatus`) und setzt es bei `verify()`
zurück. Unser QMS-Endstatus heißt seit 14.12.2026 wie upstream `approved`, damit die
Kern-Invalidierung freigegebener QMS-Seiten auch bei uns greift. Die Such-Integration
(`search.controller.ts`: `verifiedOnly` + `verificationStatus` in Treffern;
`search-spotlight-filters.tsx`) bleibt per `Feature.PAGE_VERIFICATION` gegated —
**bewusst nicht freigeschaltet** (Entscheidung 14.12.2026).

**Wo die Flows anpassbar sind:**
- **Statusfluss / Ablauf-Logik (Server):** `apps/server/src/core/page/page-verification/page-verification.service.ts` — Status-Übergänge, `computeExpiresAt()` (Period/Fixed/Indefinite) und `EXPIRING_THRESHOLD_DAYS` (Vorwarn-Fenster, aktuell 14 Tage).
- **UI-Optionen (Typen, Ablaufmodi, Perioden-Einheiten):** `apps/client/src/features/page-verification/components/page-verification-modal.tsx` (Setup-Formular) und die Enums in `.../types/page-verification.types.ts`.
- **Berechtigungen (wer darf verifizieren/verwalten):** `page-verification.service.ts` (`assertCanManage`, verify/reject-Checks).

---

### B6) Webhooks (outbound)

Eigenimplementierung (inspiriert von `russellbrenner/docmost`, aber Clean-Room):
Docmost sendet HMAC-signierte HTTP-POSTs, wenn Events im Workspace passieren.

**Server — neue Dateien:**
- `apps/server/src/core/webhook/` (controller, service, module, dto)
- `apps/server/src/database/repos/webhook/webhook.repo.ts`
- `apps/server/src/database/migrations/20260701T120000-webhooks.ts` (Tabelle `webhooks`)

**Server — Touch-Points:**
- `core/core.module.ts`: `WebhookModule` in `imports`
- `database/database.module.ts`: `WebhookRepo` in `providers` **und** `exports`
- `database/types/db.d.ts` + `entity.types.ts`: `Webhooks`-Interface + Aliase (manuell,
  da kein Codegen läuft)

**Mechanik:** `WebhookService` lauscht via **expliziter** `@OnEvent(EventName.PAGE_*/SPACE_*/WORKSPACE_*)`
(kein globaler Wildcard-Umbau am EventEmitter), filtert Webhooks nach abonnierten Events,
signiert den Body mit HMAC-SHA256 (`X-Docmost-Signature: sha256=…`) und sendet per `fetch`
(Timeout, best-effort — blockiert nie den auslösenden Request). Seit v0.96.0 läuft jede
Zustellung durch Upstreams **SSRF-Schutz** (`integrations/outbound`: `OutboundUrlGuard` +
`OutboundAgentFactory`): URL wird bei Create/Update (→ 400) und vor jeder Zustellung geprüft,
die Verbindung auf die geprüfte IP gepinnt, Redirects werden nicht gefolgt. Private/interne
Ziele sind gesperrt, solange `ALLOWED_PRIVATE_NETWORKS` sie nicht freigibt (bei uns gehen
Webhooks nur an öffentliche Endpunkte). Routen:
`POST /webhooks(/create|/update|/delete)`, `GET /webhooks/events` (Admin-only).

**Client — neue Dateien:**
- `apps/client/src/features/webhook/` (service, queries, types, `components/create-webhook-modal.tsx`)
- `apps/client/src/pages/settings/workspace/webhooks.tsx`

**Client — Touch-Points:**
- `App.tsx`: Route `/settings/webhooks`
- `components/settings/settings-sidebar.tsx`: Eintrag „Webhooks" (Workspace, role admin)

### B7) Resolve Comments — ~~EE-Nachbau~~, seit v0.98.1 nativ im Kern

Upstream v0.98.1 liefert Resolve Comments komplett im Kern (Route `POST /comments/resolve`,
`CommentService.resolve()` inkl. Benachrichtigung, Yjs-Mark für Viewer und Audit
`comment.resolved`/`comment.reopened`; Client `features/comment/components/resolve-comment.tsx`
und `useResolveCommentMutation` ohne Feature-Gate, `ee/comment` gelöscht). Unser Nachbau
(`resolveComment()`, `ResolveCommentDto` in `update-comment.dto.ts`, Client-Mutation,
`canResolve = true`) ist **entfallen**, die Dateien entsprechen Upstream.

**Server — verbleibender Touch-Point (Härtung):**
- `core/comment/comment.controller.ts` → `resolve()`: `@OAuthScope('write')` und dieselbe
  workspace/`deletedAt`-Seitenprüfung wie die übrigen Kommentar-Routen (Upstream prüft nur
  `!page`).

### B8) MCP-Server (Docmost als MCP-Anbieter)

Docmost stellt einen MCP-Server unter **`/mcp`** bereit (vom `/api`-Prefix in
`main.ts` ausgenommen — seit v0.96.0 macht Upstream das selbst, kein Touch-Point mehr), damit externe AI-Clients auf den
Wiki-Inhalt zugreifen. Clean-Room, kein EE-Code; nutzt seit v0.97.0
`@modelcontextprotocol/server` **v2** (Upstream hat `@modelcontextprotocol/sdk` entfernt).

**Server — neue Dateien:**
- `apps/server/src/integrations/mcp/` (`mcp.controller.ts`, `mcp.service.ts`, `mcp.module.ts`, `mcp.service.spec.ts`)

**Server — Touch-Points:**
- `app.module.ts`: `McpModule` in `imports`
- `core/workspace/services/workspace.service.ts`: EE-Lizenz-Gate für `mcpEnabled` entfernt

**Mechanik:** Streamable-HTTP **stateless** — frischer Server pro Request, **kein** Session-Store. Zwei Protokoll-Generationen (Weiche über `isLegacyRequest`): 2025er-Clients über `WebStandardStreamableHTTPServerTransport` (`sessionIdGenerator: undefined`, `enableJsonResponse` → reines JSON wie bisher; der SDK-eigene Legacy-Fallback würde immer SSE liefern), 2026-07-28-Clients über `createMcpHandler(..., { legacy: 'reject', responseMode: 'auto' })`. Node-`req`/`res` werden in Web-`Request`/`Response` übersetzt. Läuft damit hinter einem Load-Balancer über **mehrere Instanzen ohne Session-Affinität**. Auth über `JwtAuthGuard`
→ Docmost-**API-Key** als Bearer; Tools sind auf die Rechte des Users beschränkt.
Tools: `search_pages`, `get_page`, `list_spaces` (read), `create_page`, `update_page`
(write). Optionales **Space-Scoping** über `?space=<id|slug>` (Suche/Anlegen laufen dann in diesem Space). `get_page` löst Autor/letzten Bearbeiter zu **Namen** auf; das Tool **`get_users`** löst beliebige User-UUIDs → Namen/E-Mail auf. Write-Tools werden nur registriert, wenn `MCP_ALLOW_WRITE != 'false'`
(Env-Kill-Switch). Aktivierung pro Workspace über das vorhandene `mcpEnabled`-Setting.
`create_page` prüft dieselben Space-/Parent-Rechte wie `POST /api/pages/create` und schreibt
`page.created` mit `metadata.source = 'mcp'`. Upstreams `enforceMcpOauth` (EE-OAuth) wird
ignoriert — `/mcp` akzeptiert nur API-Keys.

**Client — neue Dateien:**
- `apps/client/src/pages/settings/workspace/mcp-settings.tsx` (URL + Enable-Toggle + Hinweise)

**Client — Touch-Points:**
- `App.tsx`: lazy Route `/settings/mcp`; `/settings/ai/mcp` (Upstreams lizenz-gegateter EE-Tab) leitet auf `/settings/mcp` um
- `components/settings/settings-sidebar.tsx`: Eintrag „MCP" (Workspace, role admin)

### B9) Multi-Workspace (Multi-Host-Modus)

Eine Docmost-Instanz (auch mehrere Replicas hinter dem Load-Balancer) bedient mehrere
**vollständig getrennte Workspaces**, je einen pro **vollem Hostnamen**
(`docmost.gevekom.one` → Gevekom, `wiki.svntn.ai` → svntn). Benutzer, Spaces, Seiten,
Admins und Audit-Logs sind über `workspace_id` getrennt (Schema/`JwtStrategy` des Kerns).
**Kein** Cloud-Modus (`CLOUD` bleibt `false`, keine Billing-/Lizenz-Logik); ohne
`MULTI_WORKSPACE=true` ist das Verhalten identisch zu Upstream.

**Server — neue Dateien:**
- `apps/server/src/integrations/multi-workspace/` (`multi-workspace.module.ts` (global), `workspace-resolver.service.ts`, `workspace-host-backfill.service.ts`, `host.utils.ts` + Specs)
- Specs: `core/auth/guards/setup.guard.spec.ts`, `integrations/environment/domain.service.spec.ts`

**Server — Touch-Points (neu auftragen):**
- `app.module.ts`: `MultiWorkspaceModule` in `imports`
- `common/middlewares/domain.middleware.ts`: Workspace-Auflösung komplett über `WorkspaceResolverService.resolveWorkspace(req.headers)`
- `core/share/share-seo.controller.ts`, `core/public-space/public-space-seo.controller.ts`: duplizierte Auflösung (`findFirst`/Subdomain) durch den Resolver ersetzt
- `core/auth/guards/setup.guard.ts`: Multi-Modus-Zweig + `getSetupHostname()`
- `core/auth/auth.controller.ts` (`setupWorkspace`), `core/auth/services/auth.service.ts` (`setup(dto, opts)`), `core/auth/services/signup.service.ts` (`initialSetup(dto, trx, opts)`): geprüften Host in derselben Transaktion als `workspaces.hostname` setzen
- `core/workspace/controllers/workspace.controller.ts`: Hostname-Änderung über `/workspace/update` im Multi-Modus verboten (403)
- `integrations/environment/environment.service.ts`: `isMultiWorkspace()`, `getWorkspaceHosts()`, `getDefaultWorkspaceHost()`
- `integrations/environment/domain.service.ts`: `getUrl(hostname)` liefert im Multi-Modus `<proto>://<workspace.hostname>` (Einladungs-, Passwort-Reset-, Benachrichtigungs-, Export- und Attachment-Links); seit v0.97.0 ebenso `getWorkspaceUrl(workspace)` (Rücksprung des Integrations-OAuth)
- `core/integration/oauth/oauth.controller.ts` (seit v0.97.0): Der zentrale OAuth-Callback der Integrationen (GitHub, GitLab, Jira, Linear, Figma, Azure DevOps, Slack …) liegt auf `APP_URL` und reicht den Code an den Workspace-Host weiter; im Multi-Modus werden dafür zusätzlich Hosts aus `WORKSPACE_HOSTS` als Rücksprungziel akzeptiert (`WorkspaceResolverService.isAllowedHost`)
- `integrations/mcp/mcp.controller.ts` (B8): `/mcp` liegt außerhalb des `/api`-Prefix, die Domain-Middleware läuft dort nicht → der Controller prüft im Multi-Modus selbst, dass Host-Workspace = Token-Workspace (sonst 403)

**Mechanik:**
- **Auflösung:** Request-Host = `X-Forwarded-Host` (letzter Eintrag, da `trustProxy: true`), sonst `Host`; lower-case, ohne Port. Nur Hosts aus `WORKSPACE_HOSTS` werden per `findByHostname` (vergleicht `LOWER(hostname)`) aufgelöst. Unbekannter oder nicht freigegebener Host → **kein** Workspace (404), **kein** Fallback auf den ersten Workspace.
- **Setup:** Erlaubt nur für einen freigegebenen Host ohne Workspace und nur, solange kein Workspace mit `hostname IS NULL` existiert. Der Host kommt aus dem Guard (nicht aus dem Client-DTO) und wird in der Setup-Transaktion gesetzt; der Unique-Index `idx_workspaces_hostname_lower` macht parallele Setups race-sicher (409).
- **Backfill Bestands-Workspace:** `DEFAULT_WORKSPACE_HOST` wird beim Start per einzelnem bedingtem `UPDATE` gesetzt, nur wenn genau **ein** Workspace existiert, dieser `hostname IS NULL` hat und der Host freigegeben und noch frei ist. Idempotent und replica-sicher. Manuelle Alternative: `UPDATE workspaces SET hostname='docmost.gevekom.one', updated_at=now() WHERE hostname IS NULL AND (SELECT count(*) FROM workspaces)=1;`
- **Start:** `MULTI_WORKSPACE=true` ohne `WORKSPACE_HOSTS` → Start bricht ab. Workspace ohne Hostname → Warnung (nicht erreichbar, Setup gesperrt). `COLLAB_URL` gesetzt → Warnung.
- **Cookies** sind host-only (pro Host getrennt). Die Collab/WS-Auth ist token-basiert (`workspaceId` im JWT).

**Env-Variablen:**
- `MULTI_WORKSPACE=true` (Default `false`)
- `WORKSPACE_HOSTS=docmost.gevekom.one,wiki.svntn.ai` (Allowlist, Pflicht im Multi-Modus)
- `DEFAULT_WORKSPACE_HOST=docmost.gevekom.one` (einmaliger Backfill des Bestands-Workspace; im **selben** Rollout wie `MULTI_WORKSPACE=true` setzen, sonst ist Gevekom bis zum Backfill 404)
- `APP_URL` bleibt (Protokoll + Fallback); `COLLAB_URL` leer lassen

**Betrieb:** HAProxy/Swarm muss beide Hosts mit erhaltenem `Host` (oder vom Proxy gesetztem/überschriebenem `X-Forwarded-Host`) auf denselben Service leiten; TLS für beide Hosts; alle Replicas mit identischer Env. Das **Setup für einen neuen Host sofort nach Freischaltung** durchführen — der erste Besucher wird Owner (alternativ Host erst nach dem Setup im HAProxy freigeben). `MAIL_FROM_*` ist global, für beide Workspaces gilt derselbe Absender. Integrationen (v0.97.0): bei den OAuth-Apps der Provider genügt **eine** Redirect-URI auf `APP_URL` (`<APP_URL>/api/integrations/oauth/<type>/callback`), auch für svntn.

### B10) Jira-Integration (Jira Cloud, Link-Vorschauen)

Upstream v0.97.0 liefert die Integrationen GitHub, Linear und Figma im Kern; **Jira**
(wie auch GitLab, Azure DevOps, Slack) liegt nur im geschlossenen EE-Modul. Nachgebaut:
ein eigener Jira-Provider auf dem Integrations-Framework des Kerns. Client-seitig war
nichts zu tun — Editor-Muster (`jira-issue`), Icon und Jira-Karte sind bereits im Kern.

**Server — neue Dateien:**
- `apps/server/src/core/integration/providers/jira/` (`jira.module.ts`, `jira.provider.ts`, `jira.service.ts`, `jira-patterns.ts` + Specs)

**Server — Touch-Points:**
- `core/core.module.ts`: `JiraModule` in `imports` (neben `LinearModule`)

**Mechanik:** Nur **Jira Cloud** (`<site>.atlassian.net`; Self-Hosted/Data Center nicht).
Atlassian OAuth 2.0 (3LO) **pro Benutzer** (Einstellungen → Konto → Verbindungen), Scopes
`read:jira-work read:jira-user offline_access`, `audience=api.atlassian.com`. Atlassian
rotiert Refresh-Tokens — der Kern speichert das jeweils neue. Beim Unfurl werden die für das
Token erreichbaren Sites (`/oauth/token/accessible-resources`) abgefragt, die Site des Links
gewählt (`cloudId`) und das Issue über `api.atlassian.com/ex/jira/<cloudId>/rest/api/3/issue/<KEY>`
mit den Rechten des Benutzers gelesen. Fremde Site oder 404 → keine Karte. Karten werden
5 Minuten in Redis gecacht (Kern-`UnfurlService`).

**Einrichtung:**
1. developer.atlassian.com → *Create* → *OAuth 2.0 integration*.
2. *Permissions* → *Jira API* hinzufügen → Scopes `read:jira-work` und `read:jira-user`.
3. *Authorization* → Callback-URL `https://docmost.gevekom.one/api/integrations/oauth/jira/callback`
   (gilt auch für `wiki.svntn.ai`, siehe B9).
4. *Distribution* → *Sharing* aktivieren, sonst kann sich nur der App-Owner verbinden.
5. Env (Stack-Datei, alle Replicas): `INTEGRATION_ATLASSIAN_CLIENT_ID`, `INTEGRATION_ATLASSIAN_CLIENT_SECRET`
   (Präfix `ATLASSIAN`, nicht `JIRA` — `credentialsKey: 'atlassian'` wie Upstream).
6. In Docmost: Einstellungen → Integrationen → Jira installieren (Admin); danach verbindet
   jeder Benutzer sein Atlassian-Konto selbst.

### Spec-Touch-Points (seit v0.98.1)

Upstream-Specs, die wegen unserer Änderungen angepasst sind (beim Upgrade mitziehen):
- `core/page/page.controller.update.spec.ts`, `page.controller.sidebar.spec.ts`: zusätzliches
  Konstruktor-Argument (`PageAuditService`, B3); im Update-Spec braucht der Audit-Mock `log`
  (Titeländerungen werden als `page.updated` geloggt).
- `core/page/services/trash-cleanup.service.spec.ts`: `PageAuditService` + Audit-Mock (B3).
- `core/space/services/space-trash.spec.ts`: DB-Mock für die `pageCount`-Abfrage, erwartete
  Purge-Metadaten `{ pageCount, reason }` (B3).
- `integrations/export/export.service.spec.ts`: Mock für
  `filterAccessiblePageIdsWithPermissions` (A7).

### B11) OIDC-Anmeldung über den gevekom-Anmeldedienst (Clean-Room, seit 12/2026)

Persönliche Konten statt Dienstkonten je Bereich. Vertrag:
`claude-arbeitsstand/vertraege/CONTRACT-docmost-oidc.md`.

**Was schon im Kern liegt:**
- Schema: `auth_providers`, `auth_accounts`, `workspaces.enforce_sso`, `workspaces.email_domains`.
- `openid-client` ist bereits Abhängigkeit.
- Die öffentlichen Workspace-Daten listen aktive Provider auf.

**Was wir nachbauen:** Server-Logik, Einstellungsseite, Login-Knopf und Fehlerseite. EE-Code wird nicht verwendet.

**Server — neue Dateien:** `apps/server/src/core/sso/`
- `sso.module.ts`, `sso.constants.ts`
- Controller: `sso-oidc.controller.ts`, `sso-provider.controller.ts`
- DTO
- Repos: `sso-provider`, `sso-account`, `sso-group-sync`
- Services: `oidc-client`, `sso-flow`, `sso-login`, `sso-provider`, `sso-group-sync`
- Utils: `sso-crypto`, `sso-redirect`, `sso-issuer`
- Specs, darunter `sso-oidc.integration.spec.ts` mit einem Mock-IdP über HTTP

**Server — Touch-Points:**
- `core/core.module.ts`: `SsoModule` in `imports`.
- `core/auth/auth.util.ts`:
  - `isEmailAllowed`: Ein Eintrag mit `@` ist eine volle Adresse, sonst eine Domain. `validateAllowedEmail` nutzt die Funktion.
  - `validateSsoEnforcementForUser`: Owner sind ausgenommen.
  - Exportiertes `setAuthCookie(res, token, env)`.
- `core/auth/auth.controller.ts` + `services/auth.service.ts`: Bei `enforceSso` sind Login, Passwort vergessen, Zurücksetzen und Verify-Token nur für Owner erlaubt (`validateSsoEnforcementByEmail/ByToken`). Der Controller delegiert `setAuthCookie` an die Util.
- `core/workspace/services/workspace.service.ts` `update()`: `emailDomains` akzeptiert Domains und volle Adressen (`workspace.util.ts`: `normalizeEmailDomainEntry`, `isValidEmailDomainEntry`).
- `apps/server/package.json`, Jest `transformIgnorePatterns`: `openid-client|oauth4webapi|jose`. Die Pakete sind reines ESM.

**Routen:**
- `GET /api/sso/oidc/:providerId/login?redirect=` und `GET /api/sso/oidc/:providerId/callback`.
- Ablauf: PKCE S256, `client_secret_post`, State-Cookie `docmost_sso_state` (HMAC, 10 min, Pfad `/api/sso`).
- Fehler leiten auf `/sso/error?code=` weiter: `session_expired`, `provider_disabled`, `signup_disabled`, `email_domain_not_allowed`, `account_deactivated`, `identity_mismatch`, `email_missing`, `no_space_access`, `idp_error`.
- Verwaltung (nur Owner und Admin): `POST /api/sso/providers` sowie `/create`, `/update`, `/delete`.
- Das Secret liegt AES-256-GCM-verschlüsselt (`v1:`) mit einem aus `APP_SECRET` abgeleiteten Schlüssel. Wird `APP_SECRET` geändert, muss das Secret neu eingetragen werden.

**Konten:**
- Zuordnung über `auth_accounts` (Provider + `sub`).
- Bestehende Konten werden beim ersten Login einmalig über die E-Mail verknüpft.
- Neue Konten entstehen nur bei `allowSignup`, und nur wenn die Adresse in der Workspace-Liste steht.

**Gruppenabgleich (`groupSync`, nur docmost.gevekom.one):**
- Claim `docmost_spaces` (Bereichs-IDs).
- Je Bereich gibt es eine verwaltete Gruppe (`isExternal`, `scimExternalId = gvk-space:<spaceId>`, Name „<Bereich> · Leser (Portal)“) mit der Rolle `reader` im Bereich.
- Bei jedem Login wird die Person in diese Gruppen aufgenommen bzw. aus ihnen entfernt. Andere Gruppen und direkte Rollen bleiben unberührt, Docmost nimmt immer die höchste Rolle.
- Ohne Bereich wird kein neues Konto angelegt.
- Der Kern schützt externe Gruppen serverseitig nicht. Manuelle Änderungen setzt der nächste Login zurück.

**Client — neue Dateien:**
- `apps/client/src/features/sso/` (Typen, Service, Queries, Utils mit Tests; Komponenten `sso-login`, `sso-provider-list`, `sso-provider-modal`, `allowed-entries-form`, `enforce-sso-switch`)
- `pages/settings/workspace/security-sso.tsx`
- `pages/auth/sso-error.tsx`
- `features/group/components/external-group-badge.tsx`

**Client — Touch-Points:**
- `App.tsx`: `Security` lädt `@/pages/settings/workspace/security-sso.tsx`, `SsoError` lädt `@/pages/auth/sso-error.tsx`. Die Routen `/settings/security` und `/sso/error` bleiben gleich.
- `features/auth/components/login-form.tsx`:
  - `SsoLogin` kommt aus `@/features/sso/...`.
  - Bei `enforceSso` blendet der Link „Owner login with password“ das Passwortformular ein.
- `features/auth/components/invite-sign-up-form.tsx`: Import von `SsoLogin` umgestellt.
- `components/settings/settings-sidebar.tsx`: Beim Eintrag „Security & SSO“ fällt `Feature.SECURITY_SETTINGS` weg, er bleibt Admins vorbehalten. Prefetch über `prefetchSsoProviders`.
- `components/settings/settings-queries.tsx`: `getSsoProviders` aus `features/sso`.
- Gruppen-UI (`group.types.ts` `isExternal`, `group-list.tsx`, `group-details.tsx`, `group-members.tsx`, `group-action-menu.tsx`): externe Gruppen tragen das Badge „Vom Portal verwaltet“. Mitglieder ändern, Bearbeiten und Löschen sind ausgeblendet.
- Locales `de-DE`/`en-US`: neue Schlüssel am Ende angehängt.
- `features/workspace/types/workspace.types.ts` importiert weiter den Typ `IAuthProvider` aus `@/ee/security/types`. Der Import ist nur ein Typ, es läuft kein EE-Code.

**Betrieb:**
- Liegt der Anmeldedienst aus Sicht der Container in einem privaten Netz, muss es in `ALLOWED_PRIVATE_NETWORKS` stehen (SSRF-Schutz).
- Der HAProxy muss `/api/sso/oidc/*` unverändert durchlassen. Die alte Weiche (Umleitung auf `docmost-login.html`, `?authToken=` → Cookie) ist seit 21.12.2026 entfernt.
- Der Abgleich läuft nur beim Login. `JWT_TOKEN_EXPIRES_IN` bestimmt deshalb, wie lange entzogene Leserechte nachwirken.

### B12) Direkt-Anmeldung auf Rechnern mit gevekom-Daemon (seit 12/2026)

Läuft auf dem Rechner der lokale gevekom-Daemon, startet die Login-Seite sofort den OIDC-Login (B11) und zeigt kein Passwortformular. Andere Rechner (z. B. Auftraggeber ohne gevekom-Konto) behalten die normale Login-Seite mit Passwort. `enforceSso` bleibt dafür aus. Löst den alten HAProxy-Weg ab (`docmost-login.html` im Anmeldedienst, `?authToken=`, A3).

**Schalter:** je Provider „Auf Rechnern mit gevekom-Daemon direkt anmelden“ (`daemonAutoLogin`), gespeichert in `auth_providers.settings` (jsonb, keine Migration). Andere Schlüssel in `settings` bleiben beim Speichern erhalten. Änderungen stehen im Audit-Log.

**Erkennung (Client):** `GET http://127.0.0.1:8080/services/info/version`, ohne Cookies, Zeitlimit 1,5 s. Daemon = Status 200 **und** eine Versionsnummer als Antwort (ein anderer Dienst auf 8080, z. B. nginx, zählt nicht). Der Endpunkt liefert keine Personendaten und keinen Code; der Daemon schickt CORS an `https://*.gevekom.one` (Linux und Windows). Chrome braucht die LNA-Richtlinie für docmost.gevekom.one (gevekomOS: `gvk-lna.json`, Windows: Google Admin).

**Ablauf auf der Login-Seite (`useDaemonAutoLogin`):**
- Kein Provider mit Schalter oder kein Daemon → normale Seite.
- Daemon, niemand angemeldet → `window.location.replace(/api/sso/oidc/<id>/login?redirect=…)`, Deeplink bleibt.
- Kein Auto-Start nach dem Abmelden (`?logout=1`) und nicht erneut innerhalb von 2 min im selben Tab (`sessionStorage gvk.daemonAutoLogin.startedAt`) → dann nur die Provider-Knöpfe, ohne Passwortformular und ohne Owner-Link.
- Angemeldete Besucher leitet weiter `useRedirectIfAuthenticated` in die App.
- Erzwingen gilt nur im Browser. Serverseitig bleibt der Passwort-Login erlaubt (Auftraggeber).

**Server — Touch-Points:**
- `core/sso/dto/sso-provider.dto.ts`, `repos/sso-provider.repo.ts` (`readDaemonAutoLogin`, jsonb-Merge), `services/sso-provider.service.ts` (Antwort, Audit).
- `core/workspace/services/workspace.service.ts` `getWorkspacePublicData`: Provider-Liste zusätzlich mit `daemonAutoLogin` (nur dieser Wert aus `settings`).

**Client — neue Dateien:** `features/sso/utils/daemon-login.ts` (+ Test), `features/sso/hooks/use-daemon-auto-login.ts`.

**Client — Touch-Points:** `features/auth/components/login-form.tsx` (Zustände checking/redirecting/daemon), `features/sso/components/sso-provider-modal.tsx` (Schalter), `sso-provider-list.tsx` (Marke), `features/sso/types/sso.types.ts`, Locales `de-DE`/`en-US` (Schlüssel angehängt).

**Lokal testen:** Der echte Daemon schickt keine CORS-Header an `http://localhost:3950`. Die Erkennung lässt sich lokal nur mit einem nachgestellten Daemon prüfen (Playwright-`route` auf `http://127.0.0.1:8080/**`).

**Altweg abgebaut (21.12.2026):** HAProxy-Weiche entfernt (het-pfSense, Frontend `webservers`), `docmost-login.html` leitet nur noch weiter, AP-Endpunkt `docmost/spaces` liefert 410 und ist nicht mehr öffentlich, A3 gestrichen. Offen: Klartext-Passwörter der Dienstkonten.

## Hinweise zur Backend-API (native Docmost-Features)

Kein Fork-Code, aber für die Backend-Integration relevant:

- **Seiten-Content aktualisieren:** `POST /api/pages/update` mit
  `{ pageId, content, format: 'markdown'|'html'|'json', operation: 'replace'|'append'|'prepend' }`.
  Der Content wird über die Collaboration-Gateway (Yjs) aktualisiert, bleibt also
  mit der Live-Bearbeitung konsistent. (`title`/`icon` optional im selben Call.)
- **Seiten anlegen:** `POST /api/pages/import` (multipart, `spaceId` + `file`) — oder
  `POST /api/pages/create`.
- **Audit-Log:** `POST /api/audit` (Suche via `query`, Cursor-Pagination) und
  `POST /api/audit/export` (CSV) — nur Workspace-Owner/Admin.

## CI / Docker-Image

Der geerbte Upstream-Workflow `.github/workflows/release.yml` (Docmosts eigene
Release-Pipeline, triggert ebenfalls auf `v*` und schlägt in unserem Fork fehl)
wurde **entfernt**. Bei künftigen Upstream-Merges ggf. erneut entfernen.

`.github/workflows/build-image.yml` baut & published das Image bei jedem
**Version-Tag `v*`** (oder manuell via workflow_dispatch) nach GHCR:
`ghcr.io/gevekom-one-gmbh/docmost-gevekom:<version>` (+ `:latest`). Die Version
wird aus dem Tag abgeleitet (`v0.96.0-1` → `0.96.0-1`). Nutzt den eingebauten
`GITHUB_TOKEN` (keine zusätzlichen Secrets). Release also z. B. via
`git tag v0.96.0-1 && git push origin v0.96.0-1`.

## Lokale Testumgebung

- Image bauen: `docker build -t docmost-gevekom:<version> .`
  (Colima/Docker-VM braucht ≥ 6–8 GB RAM, sonst OOM beim `server:build`.)
- Start: `docker-compose up -d` (Override mit echtem `APP_SECRET` verwenden).
- Schneller Dev-Loop ohne Image-Rebuild:
  - Backend: `DATABASE_URL=... REDIS_URL=... APP_SECRET=... PORT=3001 NODE_ENV=production pnpm --filter ./apps/server run start:prod`
    (db/redis-Ports müssen dafür in der Compose-Datei published sein)
  - Frontend: `APP_URL=http://localhost:3001 nx run client:dev` → Vite auf :5173 (proxyt `/api`)
- Headless-Tests: Playwright-Skripte gegen die Vite-URL (Login → Feature durchklicken).

## Bekannte Betriebs-Hinweise

- **Postgres-Major-Wechsel** (z. B. 16→18) ist kein In-Place-Upgrade — vorher Backup/Dump.
- **MFA-Erzwingung** workspace-weit würde Service-Account-Logins (Bearer-Token-Flow) brechen.
- **Einladungen laufen seit v0.98.1 ab** (Migration `workspace-invitation-expiry`: Bestands-
  Einladungen bekommen `created_at + 7 Tage`, ältere sind nach dem Update sofort abgelaufen;
  „Erneut senden"/Link kopieren erneuert sie).
- `/auth`-Endpunkte haben einen **Rate-Limiter** (Throttler).
