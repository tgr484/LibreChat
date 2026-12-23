# Service views for MCP workflows

A tool can return a link to a report or other task in its web application. To open
that link inside LibreChat, register the web application in `librechat.yaml` and
tell the MCP agent to show the tool's full URL as a Markdown link. The **Services**
sidebar entry also opens the catalog directly.

```yaml
interface:
  mcpServiceViews:
    avance:
      title: "Авансовые отчёты"
      url: https://ao1.intranet.example/
      linkPaths:
        - /report
```

The key identifies the view at `/services/<key>`. The URL sets the trusted browser
origin and the view's default page. Each optional `linkPaths` entry matches its
path and descendants on that exact origin. For example, `/report` matches
`/report/123` and leaves archive links such as `/api/jobs/123/archive` as direct
downloads. The service screen handles authentication, uploads, review, and
downloads with its own application permissions. Existing MCP access controls
apply to the tools independently of the catalog.

Host the web application on a separate origin from LibreChat. Use HTTPS in
production. Configure the service's `Content-Security-Policy: frame-ancestors`
to allow the LibreChat origin, and permit the service origin in any `frame-src`
directive on the LibreChat deployment. If the service uses session cookies, use
origins on the same site and verify the SSO flow in the browser. The service view
also offers a direct link in a separate tab.

AvanceReportService ships the complete example in `librechat.mcp.example.yaml`.
Set its `LIBRECHAT_ORIGIN` to the browser origin of LibreChat. Point its
`PUBLIC_BASE_URL` at the same origin as the registered service URL. Use the same
shared key for `AVANCE_MCP_SHARED_KEY` in LibreChat and `MCP_SHARED_KEY` in
AvanceReportService. After merging the YAML and granting the agent the
`avance` tools, ask it to create an АО-1, follow the link, and return to the chat
to ask for the status of that report.
