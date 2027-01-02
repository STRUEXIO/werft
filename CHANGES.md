# Werft 0.384.1 · 2027-01-02

Include the restore script and access reconciliation SQL in the public source package so the restore checks can run.
Ship the document reader in the public container image for Word, Excel and PowerPoint indexing.

# Werft 0.384.0 · 2027-01-02

Restore new decision requests in the same browser tab after checking access again. Retry an unchanged submission without creating a duplicate.
Copy complete invitation links on narrow screens and select the link manually if clipboard access fails.
Recheck webhook permissions before delivery, isolate queued events when destinations change and show delivery status.
Create tasks from linked cloud documents and protect restricted file names in search and activity.
Review omitted cloud links before copying a project.
Keep keyboard focus on the active control when reviewing portfolio reports.
Share portfolio filters with other leads, inspect later capacity and see the impact of pending time costs.
Remember a portfolio project and relative workload week per account and workspace in the current browser.
Review deadlines, reported overloads and budget directly from the portfolio timeline.
Expand schedule warnings to review all overloaded assignees and dates before applying changes.
Preserve working duration when moving successors and preview overloads for authorized capacity viewers.
Compare critical paths, float and milestone margins in calendar or workspace working days.
Allow working-day spacing for dependent tasks in the schedule preview using workspace holidays.
Add optional local German and English text recognition for the first three pages of scanned PDFs.
Fill spare indexing slots with pending files earlier in the queue, avoiding an extra polling interval.
Clear project views before navigating away on live revocation. Discard in-flight assistant answers when a referenced file changes or becomes inaccessible.
Open full search hits at the matching PDF page or a uniquely identifiable Office preview page.
Search PowerPoint slide text and see the first matching slide number in full search.
Search Excel cell values and see the first matching worksheet alongside the excerpt.
Search current PDF text and Word documents in the background. Full search shows short excerpts and PDF page numbers.
Workspace administrators can appoint a time-limited team deputy and see counts of requests unanswered for 48 hours.
Project leads can turn explicitly shared daily reservations into tasks. Only the unused time remains reserved.
Project leads with planning access can compare estimated costs across alternative weeks using project and personal hourly rates.
Team leads can reserve available hours for one person after approval. Capacity calculations include efforts beyond the previous 20,000-task limit.
Project leads can request hours from another team. Team leads can approve, decline or suggest a different week without seeing project details.
Workspace administrators can designate a team lead to review workload and daily overload for that team without granting access to projects.
Project leads with team capacity access can save private role estimates and compare alternative weeks without assigning work.

# Werft 0.383.0 · 2027-01-01

Invitation emails now follow the active interface language when the inviter uses automatic language selection.
Guests without projects now see how to get an invitation instead of instructions to create a project.
Project guest invitations now show the full link on narrow screens and offer a copy button.
Creating a task now resolves its list workflow once and avoids loading notification details for self-assignment.
Live task changes now share scheduled refreshes of project statistics, links and approval views while task rows still update immediately.
Project leads can download verified file records up to 2 GiB through the browser download manager. Allow temporary disk space for each concurrent export.
Live task lists now reuse unchanged rows when new tasks shift them across page boundaries.
Task rows now skip building a project member lookup when no assignees are displayed, reducing rendering work during live updates.
Creating tasks now uses fewer database queries while holding the project task counter lock.
Schedule previews and batch changes now place predecessors before their successors regardless of database scan order.
Quick search now ranks visible tasks per project for small project sets and resolves equal timestamps consistently.
Project leads can preview rules relative to a timed deadline and compare scheduled and actual execution in the run log.
Concurrent project refreshes can share a consistent snapshot for unrestricted members while preserving individual permission checks.
Quick and full search now match the current contents of readable UTF-8 .txt and .md files up to 512 KiB. Existing files are indexed gradually.
Project leads can export visible file versions and approval records before trashing a project. The full JSON export requires access to every area.
Tasks now distinguish identically named attachments by upload time and position in previews and accessible actions.
Project leads can preview pending time costs and the balance after transfer in status reports. Unrated hours are listed separately.
Task creation rules can preview the latest approval follow-up against the selected origins and conditions.
Open tasks now offer Comment and complete alongside Send. The combined action saves both changes together and survives a lost response.
Error notifications can be dismissed immediately, including when they cover a mobile retry button.
Task tables explain the active sort order and use ascending task numbers to break ties after existing sort criteria.
Schedule reviews show all affected tasks, filter blockers by task and explain each conflict. Simple date batches reuse task and event queries. The timeline now reports critical branches, total float and milestone margins.
Project leads with team planning rights can now see daily overloads in status reports and jump to the relevant week without revealing other projects’ task titles.
Status reports and printouts separate main tasks from subtasks, use singular day labels and show open commitments alongside actual costs and available budget.
Administrator role changes preserve an existing local password fallback. The provider form asks administrators to confirm local exceptions and a separate emergency sign-in test.
Workspace administrators can opt into SCIM group management for new tokens. Local teams remain separate. User administration now distinguishes linked providers from those allowed by configuration and explains local sign-in and MFA exceptions.
Approval procedures remain visible when old review requests are missing. Werft explains when managers must withdraw and restart a procedure to collect all required votes.
CSV imports now preserve dependencies, offer linked subtasks and flag omitted fields. Jira and Asana files can be reviewed against existing imports before creating copies or updating titles and due dates.
The provider list now explains logout scope and when administrators need to end sessions in Werft.
Opening task details now uses the already loaded view directly after idle preloading.
Project search starts while the result list loads. Enter submits a pending query immediately and still opens the selected result.
Conflicting task titles now stay available for comparison. Choosing a local title checks the reviewed version again before replacing it.
Screen readers now announce successful single-task creation from the list and undoing a task move without shifting focus.
Offline task menus now avoid failed imports that could prevent opening a date picker after reconnecting in Chromium 153.
Search keeps early keystrokes while results load. Offline task menus keep title editing available. Keyboard moves support undo. Project cards highlight visible budget deficits and high risks.
Automation logs and the latest run now explain when an assignee was already responsible while other actions succeeded.
Dragging a calendar task now targets the day under the pointer. Automatic scrolling starts closer to the edge to avoid unexpected week changes.
Project cards now compute open, completed and overdue totals together while preserving visibility rules.
Plain title imports now batch follows and creation events when no creation rule or guest scope requires individual handling.
Multi-title inserts now update project activity once per batch while retaining individual task events.
Pasting plain titles into one open or active column can now insert them together. The database still assigns task numbers transactionally.
Task imports and concurrent status category changes now lock the project before the workflow to avoid a deadlock and a transaction retry.
Task imports reuse the locked destination list and its workflow within each transaction. Per-task status rules and access checks still apply.
Live task updates can travel together in a single WebSocket message. Existing clients continue to receive individual events.
Bulk creation from task titles reuses inserted rows to avoid repeated reads while holding the project counter.
Creating a task avoids redundant database reads while holding the project number counter. Assignment and label ordering is preserved.
The load test can stagger snapshot requests and check affected accounts for stale task versions after missing live updates.
Live subscriptions check replay depth before fetching event bodies. The load test separately counts deliveries for changes started with all subscriptions confirmed.
Quick search can use the task title index directly and limits contact role matches to tasks in projects where the caller may view personal data.

Service restarts also disconnect shared note editors and drain idle HTTP connections after active requests. The load test distinguishes late, missing and duplicate live updates.

Project leads can preview approval blockers and optionally transfer sole assignments when removing a member. Project history retains permitted names until account deletion. New approval substitutions include project context in audit exports.

Instance administrators can block sign-in across workspaces. OIDC providers can end related sessions. Project updates resume after resync, reports refresh before printing, and project leads can repair missing rule assignments.

Breaking operational change — restore requires confirmed access data and an operator ID, invalidates credentials and leaves the application stopped for review. See ADR 0410.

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
