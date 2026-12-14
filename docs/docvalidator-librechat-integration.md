# Интеграция DocValidator в LibreChat — конфигурация серверного окружения

Документ для агента, разрабатывающего LibreChat (форк `rndai/RND-AI_LibreChat`).
Цель: адаптер, при котором вложения чата идут напрямую в DocValidator, минуя
OCR-текст в контексте чата. Всё ниже проверено по живым конфигам и коду 07.12.2026.
Секреты не приведены — имена переменных в `.env` на хосте.

## 1. Топология

- Всё на одном хосте **rnd-ai-apps (10.23.139.81)**, общая docker-сеть `internal`
  (`rnd-ai-apps_internal`): `librechat`, `dochub`, `mddoc`, `ocr-shim`,
  `docvalidator`, `docvalidator-web`, `mongodb`, `rag-api`.
- Публичный вход — только nginx-шлюз rnd-ai-gateway (10.23.139.80), wildcard-сертификат
  `*.rnd-ai.rn-t.ru` (`/etc/ssl/llm-ca/`). Наружу: `chat.rnd-ai.rn-t.ru` → :3080,
  `docvalidator.rnd-ai.rn-t.ru` → :8085(web)/:8084(api).
- **ГРАБЛЬ DNAT (подтверждено живым прогоном 26.11):** из контейнера в ту же
  пользовательскую bridge-сеть опубликованный host-порт НЕ работает
  (`curl http://dochub:8082` = 000 при живом DNS). Межконтейнерные вызовы —
  ТОЛЬКО по имени сервиса и внутреннему порту. Для LibreChat это
  `http://docvalidator:8000` (не 8084!).

## 2. Сервисы в rnd-ai-apps/docker-compose.yaml (прод, 07.12.2026)

| сервис | образ | внутри сети | опубликовано |
|---|---|---|---|
| librechat | docker.sphere.rn-t.ru/docker-rnd-ai/librechat:1.3.7 | :3080 | 3080:3080 |
| docvalidator (API) | .../docvalidator:0.2.13 | :8000 | 8084:8000 |
| docvalidator-web (nginx SPA) | .../docvalidator-web:<tag> | :80 | 8085:80 |
| dochub | .../dochub:2.18.9 | :8000 | 8082:8000 |
| mddoc | .../mddoc:2.2.1 | :8000 | 8083:8000 |

Compose-контейнер LibreChat: `read_only: true`, `cap_drop: ALL`, tmpfs `/tmp`
(uid 1000), монтирования: `./librechat/librechat.yaml:/app/librechat.yaml:ro`,
`./librechat/uploads:/app/uploads`, `./librechat/RN-T.RU.crt:/app/ca.crt:ro`
(`NODE_EXTRA_CA_CERTS=/app/ca.crt`), `env_file: .env`.
Прочее env: `ENDPOINTS=custom,agents`, `OPENAI_BASE_URL=https://llmproxy.rnd-ai.rn-t.ru`,
`RAG_API_URL=http://rag-api:8000`, `FILE_UPLOAD_SSE_ENABLED=true`.

## 3. Живой librechat.yaml (/opt/rnd-ai-apps/librechat/librechat.yaml)

Версия конфига `1.3.12`. Релевантные секции:

```yaml
thinking: { enabled: true, ... }
dochub:
  enabled: true
  baseURL: "http://dochub:8000/api/integration/v1"
  keyId: "2026-09"
  privateKeyPath: "/app/secrets/librechat-dochub.pem"   # примонтирован ro из ./secrets/
  allowedAddresses: ["dochub:8000"]
  agents: { endpoint: "RNT", model: "Qwen-3.8-Flash", office: true }
modelSpecs:
  prioritize: true
  addedEndpoints: ["agents"]
interface:
  agents: { use: true, create: true, share: true }
  fileSearch: true
  fileAttachOptions: false
  toolsDropdown: false
mcpSettings:
  allowedAddresses:
    - '10.23.139.86:8765'
    - '10.23.139.86:8090'
ocr:
  strategy: "mistral_ocr"
  baseURL: "http://ocr-shim:8000"
  allowedAddresses: ["ocr-shim:8000"]
fileConfig:
  fileTokenLimit: 200000
  endpoints:
    default: { fileLimit: 5, fileSizeLimit: 20, totalSizeLimit: 50 }  # МБ
    # supportedMimeTypes: pdf, docx, xlsx, pptx, txt, md, json, image/*
```

Секции `mcpServers:` в проде НЕТ ( DocValidator туда ещё не вписан — см. §7).
В вилке нет ни одной строки `docvalidator` в RND-AI-репо (compose/nginx/firewall на .81
раскатаны вручную, в git-зеркале cfgsync ещё не отражены — cfgsync догонит сам).

## 4. MCP-контракт DocValidator (app/routes/mcp.py, репо rndai/RND-AI_DocValidator, main=f31223d)

- Транспорт: **streamable HTTP, stateless, ТОЛЬКО POST /mcp**. GET/DELETE → 405.
  SSE нет. Протоколы: 2024-11-05 / 2025-03-26 / 2025-06-18.
- `notifications/initialized` обязан возвращать пустой **202** (регресс 26.11, исправлен).
- Заголовок `Accept: application/json` ОБЯЗАТЕЛЕН, иначе 406.
- Тело JSON-RPC ограничено **64 КиБ** самим приложением (413).
- Auth: `Authorization: Bearer $MCP_API_KEY` (env-имя в .env apps:
  `DOCVALIDATOR_MCP_TOKEN`). Сравнение по строке, без нормализации. Без ключа — 401 +
  `WWW-Authenticate: Bearer`.
- Все вызовы работают от одного сервисного юзера `mcp_service` (app/services/mcp_identity.py):
  документы, заведённые через MCP, принадлежат ему. Per-user атрибуции в MCP сейчас нет.
- Инструменты (именно 6, ровно такие схемы):

| инструмент | вход | семантика |
|---|---|---|
| `list_profiles` | {} | профили: роли пакета + группы критериев. Точка входа |
| `import_document` | `{dochub_doc_id}` (document_id — только уже свой) | регистрация дока из DocHub; байты через MCP НЕ ходят; асинхронная конвертация через MDdoc |
| `detect_role` | `{document_id}` | классификация в роль профиля (tz/kp/presentation), 409 пока не `done` |
| `start_validation` | `{profile_key, documents:[{document_id|dochub_doc_id}], llm_mode?, llm_model?, llm_judge?}` | старт прогона, отвечает сразу, Возвращает `run_id`; прогон 10–15 мин |
| `get_validation_status` | `{run_id}` | статус + прогресс по критериям |
| `get_validation_report` | `{run_id}` | markdown-таблица + процент соответствия (2–4k токенов) |

- `inputSchema`: `additionalProperties: false`, строгая типизация (pydantic strict).
- lifecycle-правило для клиента: запуск → `run_id` → НЕ поллить в том же ходе
  (поллинг пачками съедает контекст); следующий ход юзера → status/report.

## 5. REST-контракт DocValidator (для прямой загрузки файлов из LibreChat — путь адаптера)

- `POST /api/documents` — multipart `file`, требует **JWT-куку `access_token`**
  (httpOnly, secure=false в проде, `JWT_EXPIRE_MINUTES`). Ответ 202 + объект документа
  `{id, original_filename, conversion_status, ...}`, конвертация становится в очередь сама.
  Другой авторизации в REST нет (ни API-ключей, ни service-token) — это открытый вопрос §8.
- `GET /api/documents?` — список (не-админ видит только `owner_id` себя)
- `GET /api/documents/{id}` / `/file` / `/pdf` (inline) / `/pages`
- `DELETE /api/documents/{id}` — 204
- `POST /api/validation-runs` — ответ содержит ключ **`id`** (не `run_id`), роль задаётся
  в `documents[].role_key` (явные роли доступны только здесь, MCP их не умеет)
- `GET /api/validation-runs/{id}` / `/report`
- Лимиты размера: `MAX_FILE_SIZE_MB=50` в бэкенде; nginx-шлюз для домена —
  `client_max_body_size 60M`; фронтенд-nginx — 50M. LibreChat со своей стороны:
  20 МБ/файл, 50 МБ/запрос — проходят впритык.
- Статусы документа: `pending → converting → done | error` (через MDdoc; источник
  `docvalidator` уже заведён в `mddoc/sources.yaml`, `SRC_KEY_DOCVALIDATOR`).
- Профили и критерии — админский REST/UI (требуют `is_admin`); за юзера их не трогать.

## 6. Готовый конфиг-блок для вставки в librechat.yaml (финальный, после патча per-user identity)

```yaml
docvalidator:
  enabled: true
  baseURL: "http://docvalidator:8000"
  allowedAddresses: ["docvalidator:8000"]
  serviceToken: "${DOCVALIDATOR_SERVICE_TOKEN}"   # env из /opt/rnd-ai-apps/.env;
                                                  # LIBRECHAT_SERVICE_TOKEN в контейнере docvalidator
  webURL: "https://docvalidator.rnd-ai.rn-t.ru"
mcpServers:
  docvalidator:
    type: streamable-http
    url: http://docvalidator:8000/mcp
    headers:
      Authorization: Bearer ${DOCVALIDATOR_MCP_TOKEN}   # env из /opt/rnd-ai-apps/.env;
                                                        # для headers подстановка НЕ проверялась
                                                        # (в url точно работает) — зонд, иначе ключ литералом
      # Per-user атрибуция: штатный плейсхолдер форка, резолвится из сессии на каждый
      # tool call (packages/api/src/utils/env.ts), сервер исключается из shared-подключений.
      # У юзера без ldapId уедет литерал {{...}} — DocValidator обязан ответить 401 (патч).
      X-LibreChat-User: "{{LIBRECHAT_USER_LDAPID}}"
mcpSettings:
  allowedAddresses:
    - '10.23.139.86:8765'
    - '10.23.139.86:8090'
    - 'docvalidator:8000'   # формат host:port; голый hostname схемой отбрасывается
                            # (normalizeAddressEntry требует порт), литерал IP тоже валиден:
                            # '10.23.139.81:8000' НЕ годится — это не тот endpoint (DNAT-грабель)
```

Зонды перед включением: tools/list под ключом = 6 инструментов; `initialized` → 202;
негатив без ключа → 401 (не 403 от nginx — публичный путь закрыт allowlist'ом 10/8 и
это верно, ход внутренний).

## 7. Что известно про механику адаптера (точки в коде форка, LibreChat v0.8.8-rc2)

Схема согласована 24.11 и не начиналась; ключевые точки на сегодня:

- Первичная разгрузка аттача агента: `api/server/services/Files/process.js`,
  `processAgentFileUpload` (~689+). `tool_resource` приходит из metadata запроса;
  без него для agent-загрузки — ошибка (~696). Ветки по `EToolResources` (~700–770);
  промоушн извлечённого текста в контекст — `createTextFile` (~788–870) с планом
  `getUploadExtractedTextPlan` (~868, прод выбирает configuredOCR из-за секции `ocr:`).
- enum ресурсов: `packages/data-provider/src/types/assistants.ts:40` (`EToolResources`:
  code_interpreter, execute_code, file_search, image_edit, context, ocr) — новый ресурс
  `doc_validation` добавляется сюда + клиентские места:
  `client/src/data-provider/Files/mutations.ts` (tool_resource в FormData, апдейт
  `agent.tool_resources`, автодобавление инструмента в `agent.tools`), `FileRow.tsx`.
- Рантайм-контекст вложений: `packages/api/src/agents/attachments.ts` (extractedText →
  в промпт) — для `doc_validation` там должен оказываться только ref (id документа
  DocValidator), не текст.
- Паттерны своего tool-адаптера в вилке уже есть: `packages/api/src/dochub/`
  (config.ts/client.ts/tools.ts + регистрация в `api/server/services/start/tools.js`)
  — DocValidator-адаптер логично строить по тому же образцу (своя секция конфига
  `docvalidator:` с baseURL/allowedAddresses/секретом, как у `dochub:`).
- DocHub-интеграция в вилке ходит по **своему JWT-контракту** (keyId + RSA-ключ
  `librechat-dochub.pem`, `/api/integration/v1`). У DocValidator такого нет — см. §8.1.
- Сборка образа: форк `rndai/RND-AI_LibreChat`, ветка main (локальный клон
  `~/Repos/LibreChat` = e719be883 = sphere/main, 73 коммита поверх upstream
  v0.8.8-rc2), Dockerfile/Dockerfile.multi в корне, push образа
  `docker.sphere.rn-t.ru/docker-rnd-ai/librechat:<след. тег>` (сейчас 1.3.7).
- Тесты вилки: jest по соседним spec-файлам; для files-менеджмента прогонять
  `api/server/routes/files/files.agents.test.js`, `packages/api/src/agents/attachments.test.ts`;
  typecheck — `npx tsc --noEmit` в тронутом воркспейсе (сборка tsdown типов не проверяет).

## 8. Открытые проектные решения (зафиксировать до кода)

1. **Аутентификация адаптера в DocValidator.** REST принимает только человеческую
   JWT-куку. Варианты: (а) сервисный аккаунт с долгоживущей JWT — устаревает по
   TTL; (б) выпустить в DocValidator service-token для REST (аналог DOCHUB_API_TOKEN) —
   минимальный патч на нашей стороне, предпочтительно; (в) загрузка через MCP —
   невозможно, MCP файлов не принимает (специально).
2. **Per-user атрибуция.** Политика владельцев в DocValidator: раздельные данные
   по владельцам, автосоздание учётки. Адаптер должен передавать identity юзера
   LibreChat (username/email из JWT-плейсхолдеров `{{LIBRECHAT_USER_USERNAME}}`) —
   тогда у нас появляется mapping lc-user → учётка docvalidator вместо общего
   `mcp_service`. Решает обе проблемы вместе с (1б).
3. **Ссылка на результат.** Прогон 10–15 мин: в чате имеет смысл отдавать `run_id` +
   ссылку `https://docvalidator.rnd-ai.rn-t.ru/runs/<id>` (веб-морда), полный отчёт —
   по следующему сообщению юзера через инструмент/адаптер.
4. **Судьба чужих ролей.** `start_validation` сам классифицирует роли; адаптеру не
   нужно угадывать tz/kp — только профиль. Профиль (`profile_key`) стоит выставить
   выбором в форме агента (как `office`/модель у DocHub-агентов).

## 9. Порядок раскатки (конвенция cfgsync)

Прод = источник правки; незакоммиченное в репо RND-AI перезапишется суточным синком.
1. патч форка → PR/мерж в main форка → сборка образа → push в registry;
2. на .81: sed тега в compose → `docker-compose up -d librechat` (бинарь `docker-compose`);
3. правки librechat.yaml — scp + `up -d --no-deps librechat`; bind-mount ro;
4. коммит compose/yaml/nginx в RND-AI после подтверждения раскатки;
5. смоук: загрузка pdf через чат-агента → docvalidator list_documents видит doc с
   owner'ом юзера → прогон → отчёт в чате ≤4k токенов, extractedText в истории чата = 0.
