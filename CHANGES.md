# Werft 0.382.0 · 2026-12-28

Markdown previews now keep headings, paragraphs and lists readable in both light and dark mode.

Werft waits three seconds before showing connection warnings on startup or resume. Pending changes still show immediately. Send a test notification to your current device from notification settings.

Person filters in task lists and boards now show and count matching subtasks with their parent titles and hide empty lists. You can turn off “Include subtasks” in the person menu. Each browser remembers this choice separately for each user.

# Werft 0.381.0 · 2026-12-28

Mobile task views keep tabs clear of notices and make room for short comment threads. Search now shows more project results and comment excerpts. Lobby counts refresh after task changes. New projects offer a guided start and an optional rule that restores the previous board column on reopening. Project leads can delegate tool management, and workspace administrators can invite people directly into a project.

# Werft 0.380.0 · 2026-12-27

Workspace AI restrictions now cover manual, automatic and scheduled agent work, including queued jobs. Drafts remain private to the requester until acceptance publishes a comment and Markdown file. The upgrade also hides previous unaccepted drafts. Copies already downloaded cannot be recalled.

Runners retry temporary connection failures without repeating model calls. Agent chat stops polling after access is denied, and the task description toolbar wraps on narrow phones.

Existing API agents can answer direct and group questions in their project. The chat shows the configured provider, model and remaining starts. Chat and task requests share the same daily limits.

# Werft 0.379.0 · 2026-12-27

### Werft Agents beta

Project teams can assign tasks to an agent, request a draft and review the result before publishing it. Compare revisions, ask for changes or cancel an active run. Project leads can limit who starts work, set daily limits and schedule recurring assignments.

Chat with a paired Codex agent inside a project and turn a reply into a task after reviewing the title and description. In a group, choose **Ask a project agent** to share a question and its answer. Everyone must have access to the project. The agent receives the question and its profile without group history or attachments.

### Upgrading

Werft Agents is off by default. Existing installations can keep using the Werft Assistant independently. Back up your database and files before upgrading. To try the beta with fictional tasks, set `WERFT_AGENTS=1`, recreate the server container and enable agents in the workspace. Chat requires a compatible Codex runner with `WERFT_AGENT_CHAT=1`. Each question counts toward the daily start limit.

Please share setup and workflow feedback in GitHub Issues. Use fictional examples and omit private messages, credentials and pairing codes.

# Werft 0.378.2 · 2026-12-26

The installed app starts much faster on slow connections. It opens the stored version and the last known data at once and loads updates in the background. A notice offers the new version when it is ready.

The whole task title is visible while you edit it in the side panel. The bar below no longer covers it, and browsers without automatic field sizing expand the field as well.

# Werft 0.378.1 · 2026-12-26

The handbook and feature lists now describe the date impact preview, deadline conflicts, predecessor chains and pinned file versions.

Test data and examples no longer refer to real organisations or people.

# Werft 0.378.0 · 2026-12-26

File share links can now either follow the current version or stay pinned to a selected version, including downloads, image previews, and Office previews. The task-link recipient preview states the effective access to the task, files, and linked tasks before a link is created.

The dependency graph now shows how many direct predecessors are known and how many are loaded in the diagram. A single action loads the selected task's entire accessible predecessor chain and centers the selection. Inaccessible or removed tasks remain hidden.

Project deadlines now have a dependency impact preview in task details, the date picker, calendar and timeline, an optional atomic reschedule with version-safe undo, and a project-wide conflict list in the dependency graph. Fixed dates and milestones remain in place.

# Werft 0.377.1 · 2026-12-25

The task list below the dependency graph refreshes right after a dependency is added or removed.

# Werft 0.377.0 · 2026-12-25

Task attachments open in a preview from Files and from the task list, with a separate download action.

Pasted task lists recognise deadlines and show them before import. An empty task table names its active filters, counts hidden tasks and offers a reset. Help explains where project leads enable tools.

# Werft 0.376.2 · 2026-12-24

See the public release comparison for product changes.

# Werft 0.376.1 · 2026-12-24

Fixed a missing preview when opening a task linked to a marked area on a plan. The preview now requests the supported 320-pixel thumbnail and preserves the selected file version.

# Werft 0.376.0 · source distribution · 2026-12-24

This AGPL-3.0-only source package covers Werft and its standalone installation. The separate STRUEX hosting platform is excluded. The bilingual documentation now includes a timeline screenshot with sample data.

English is now the default language for new installations. The environment template, Compose files, build instructions and startup messages are in English. Existing instances can set `WERFT_LANGUAGE=de` to retain German.

Security reports go to security@struex.com. The page footer links to the source archive, license and third-party notices, including on public pages.

Derived from 31242e6ebf25ee60eb963255f7fae4f2551d0ffe. Changes include updated application dependencies, the htmlparser2 compatibility override, a local Compose build, loopback ports, workspace build ordering, a source download and new bilingual installation instructions. The background library uses locally generated abstract designs under the original identifiers to preserve saved references. Regenerate with `pnpm backgrounds`.

The test certificates and keys in apps/server/test/fixtures are public test material. Never trust or reuse them. Private deployment automation, editorial materials and internal planning documents are excluded.
