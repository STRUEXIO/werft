# Werft feature guide

[Deutsch](features.de.md) · [Operations guide](operations.md) · [Environment template](../.env.example) · [Docker Compose](../docker-compose.yml) · [User manual](index.md)

Project leads can enable additional project tools. Your role, area permissions, and workspace policies also determine which features are visible.

**Scanned PDFs** · Set `WERFT_PDF_OCR` to `on` to enable local German and English text recognition on the first three pages of scanned PDFs without a text layer. The default is `off`.

**Reading the Configuration Column** · The default installation requires `WERFT_URL`, `WERFT_SECRET`, and `DB_PASSWORD`. A dash indicates no additional environment variable is specific to the feature. Integrations may still require credentials in the interface. The column lists both connection requirements and optional defaults or limits. Enter values in a private `.env` file or as Portainer stack variables, then redeploy. Settings marked for custom server configurations are outside the standard Compose stack.

**Getting started** · You can also configure email in instance administration. Set up AI, Jira, identity providers, and external drives in Werft. The AI assistant requires a third-party provider. Review the content you plan to send to the provider before enabling it.

[Werft Agents](operations.md#werft-agents) is optional from 0.379.0. Enable it with `WERFT_AGENTS`. `WERFT_AGENT_DAILY_LIMIT` caps direct API starts per project per UTC day (default 20, zero disables them). `WERFT_AGENT_LOCAL_URL` and `WERFT_AGENT_LOCAL_MODELS` select a trusted local endpoint and allowed models.

## Contents

1. [Getting started and personal preferences](#section-1)
2. [Workspaces and projects](#section-2)
3. [Tasks and views](#section-3)
4. [My Day, calendars, and notifications](#section-4)
5. [Files and media](#section-5)
6. [Notes, wiki, and journal](#section-6)
7. [Communication, approvals, and decisions](#section-7)
8. [Requests, forms, and email](#section-8)
9. [Events and contacts](#section-9)
10. [Reporting, time, and costs](#section-10)
11. [Automation and workflow templates](#section-11)
12. [Access and external collaboration](#section-12)
13. [Integrations and interfaces](#section-13)
14. [AI assistant and tools](#section-14)
15. [Administration and privacy](#section-15)
16. [Installation and operations](#section-16)

<a id="section-1"></a>

## Getting started and personal preferences

<details><summary>Screenshot · Initial setup</summary>

![Initial setup](images/en-setup.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Initial setup](handbook/26.en.md#how-1)** | Create your first account and workspace. Locate the generated key in the private app log unless you specify one. | `WERFT_SETUP_KEY` `WERFT_ADMIN_EMAIL` |
| **[Instance name](handbook/23.en.md#how-2)** | Assign a name to the installation for team members. | `WERFT_INSTANCE_NAME` |
| **[Language](handbook/02.en.md#how-3)** | Select English or German. The server default applies to email and users without a preference. | `WERFT_LANGUAGE` |
| **[Sign-in](handbook/02.en.md#how-4)** | Sign in with email and password, or accept an invitation to regain access. | — |
| **[Sign-in link](handbook/02.en.md#how-4)** | Request an email link to sign in without a password. Requires outgoing mail. | `SMTP_HOST` |
| **[Reauthentication](handbook/02.en.md#how-4)** | Confirm sensitive account changes with a password or a fresh sign-in link. | — |
| **[Passkeys](handbook/02.en.md#how-7)** | Set up or remove device-based credentials for sign-in. | — |
| **[Company sign-in](handbook/02.en.md#how-7)** | Link your account to a configured identity provider. | — |
| **[Profile](handbook/02.en.md#how-3)** | Update your display name, profile photo, and account information. | — |
| **[Appearance](handbook/02.en.md#how-3)** | Customize display settings and task detail layout. | — |
| **[Install as an app](handbook/02.en.md#how-3)** | Open Werft from your home screen or desktop and continue working on mobile. | — |
| **[Lobby](handbook/03.en.md#how-12)** | Group project cards into folders. | — |
| **[Lobby widgets](handbook/03.en.md#how-13)** | Select content, layout, and background for your personal dashboard. | — |
| **[Personal cards](handbook/03.en.md#how-13)** | Add notes, a clock, and the configured assistant as widgets. | — |
| **[Portfolio status](handbook/03.en.md#how-13)** | Show news, pending requests, tasks, and events across projects. | — |
| **[Quick entry and drop zone](handbook/03.en.md#how-13)** | Capture work and drop files from the lobby. | — |
| **[Portfolio timeline](handbook/03.en.md#how-12)** | Compare project schedules on a single timeline. | — |
| **[Switcher](handbook/09.en.md#how-18)** | Switch between projects and return to recent work. | — |
| **[Command palette](handbook/09.en.md#how-18)** | Search and run commands or navigate using keyboard shortcuts. | — |
| **[Keyboard shortcuts](handbook/27.en.md#how-20)** | Open the shortcut reference and perform common actions without a mouse. | — |
| **[Offline status](handbook/24.en.md#how-21)** | View the last loaded state and sync queued changes when connectivity returns. | — |
| **[Save status](handbook/24.en.md#how-21)** | Detect pending saves and conflicting edits. | — |
| **[Search](handbook/09.en.md#how-18)** | Filter content and activity and open results in context. | — |
| **[Hints and help](handbook/10.en.md#how-24)** | See suggested next steps, disable hints, or open help. | — |

<a id="section-2"></a>

## Workspaces and projects

<details><summary>Screenshot · Project statistics</summary>

![Project statistics](images/en-overview.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Workspaces](handbook/23.en.md#how-25)** | Create, configure, and retire separate groups of projects. | — |
| **[Workspace lifecycle](handbook/23.en.md#how-25)** | Manage workspaces and review impacted content before deleting. | — |
| **[Teams](handbook/23.en.md#how-25)** | Group users and control access via teams. | — |
| **[Team import](handbook/23.en.md#how-25)** | Add multiple project members using a team. | — |
| **[Team archive](handbook/23.en.md#how-25)** | Archive inactive teams and locate them in administration. | — |
| **[Invitations](handbook/23.en.md#how-25)** | Copy or email invitation links and manage pending joins. | — |
| **[New projects](handbook/03.en.md#how-12)** | Begin from scratch or a template and set dates and appearance. | — |
| **[Project statistics](handbook/08.en.md#how-32)** | Compare progress, open work, and overdue tasks using project metrics. | — |
| **[Purpose and phase](handbook/04.en.md#how-33)** | Include a purpose statement and differentiate between planned, active, and completed projects. | — |
| **[Data notice](handbook/04.en.md#how-33)** | Display guidance on data that should stay out of a project. | — |
| **[Template catalog](handbook/22.en.md#how-35)** | Browse templates by industry or use case. | — |
| **[Project plan](handbook/22.en.md#how-35)** | Customize building blocks, roles, and date anchors in a template. | — |
| **[Custom templates](handbook/22.en.md#how-35)** | Store reusable building blocks and project templates. | — |
| **[Template checks](handbook/22.en.md#how-35)** | Review potentially sensitive template content before sharing. | — |
| **[Template versions](handbook/22.en.md#how-35)** | Publish a workspace template and save future edits as drafts. | — |
| **[Duplication](handbook/22.en.md#how-35)** | Start a new project by copying an existing one. | — |
| **[Project transfer](handbook/23.en.md#how-25)** | Move a project to a different workspace. | — |
| **[Project design](handbook/04.en.md#how-33)** | Set a cover image, colors, symbols, and project header. | — |
| **[Project tools](handbook/04.en.md#how-33)** | Turn on relevant modules and customize the toolbar. | — |
| **[Overview](handbook/08.en.md#how-32)** | Arrange metrics, pins, pending feedback, and tool widgets. | — |
| **[Project status](handbook/08.en.md#how-32)** | Summarize progress and concerns in a brief explanation. | — |
| **[Signals](handbook/08.en.md#how-32)** | Identify blocked work and pending decisions. | — |
| **[Areas](handbook/20.en.md#how-47)** | Group content into ordered areas and subareas. | — |
| **[Area coordination](handbook/20.en.md#how-47)** | Assign a team or individual responsible for a specific area and its subareas. | — |
| **[Visibility](handbook/20.en.md#how-47)** | Limit team access and keep personal content private. | — |
| **[Moving content](handbook/20.en.md#how-47)** | Move tasks, files, pages, topics, contacts, and requests, then check access changes. | — |
| **[Archive](handbook/22.en.md#how-51)** | Remove completed projects from active views and reopen them. | — |
| **[Trash](handbook/22.en.md#how-51)** | Review deleted projects and content, restore or permanently delete them. | — |

<a id="section-3"></a>

## Tasks and views

<details><summary>Screenshot · Quick capture</summary>

![Quick capture](images/en-list.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Quick capture](handbook/05.en.md#how-53)** | Add tasks inline, paste text, or convert files into tasks. | — |
| **[Lists and sections](handbook/05.en.md#how-53)** | Group, sort, and drag tasks to reorder. | — |
| **[List design](handbook/05.en.md#how-53)** | Select list colors, symbols, and visible details. | — |
| **[Assignment](handbook/05.en.md#how-56)** | Assign owners, participants, and contacts who don’t have a Werft account. | — |
| **[Labels and priority](handbook/05.en.md#how-56)** | Categorize work and set urgency levels. | — |
| **[Task keys](handbook/05.en.md#how-56)** | Search for tasks by project prefix and number, and copy direct links. | — |
| **[Custom fields](handbook/06.en.md#how-59)** | Capture structured data and show it in views. | — |
| **[Description](handbook/06.en.md#how-59)** | Add formatted text, links, and embedded content to tasks. | — |
| **[Code blocks](handbook/06.en.md#how-59)** | Format code and copy entire code blocks. | — |
| **[Task design](handbook/06.en.md#how-59)** | Use images, symbols, and colors to differentiate tasks. | — |
| **[Detail view](handbook/06.en.md#how-59)** | Open tasks in a docked panel or full screen to view details. | — |
| **[Checklists](handbook/06.en.md#how-64)** | Mark off steps and track remaining items. | — |
| **[Subtasks](handbook/06.en.md#how-64)** | Split large tasks into smaller, independently managed pieces. | — |
| **[Scheduling](handbook/06.en.md#how-66)** | Set start dates, deadlines, durations, and milestones. | — |
| **[Event-relative dates](handbook/06.en.md#how-66)** | Shift due dates based on events or remove them from a task. | — |
| **[Recurrence](handbook/06.en.md#how-66)** | Define rules for recurring tasks and their next occurrence dates. | — |
| **[Dependencies](handbook/06.en.md#how-69)** | Link predecessor and successor tasks and identify blocked ones. | — |
| **[Date impact preview](handbook/06.en.md#how-69)** | Review how a new due date affects following tasks, move them together, and undo the change. | — |
| **[Deadline conflicts](handbook/06.en.md#how-69)** | List tasks that start before their predecessor ends. | — |
| **[Related items](handbook/06.en.md#how-69)** | Connect related tasks and project content. | — |
| **[Quotes](handbook/06.en.md#how-71)** | Preserve statements and their context and source within a task. | — |
| **[Workflow rules](handbook/07.en.md#how-72)** | Set specific states and prerequisites for column transitions in a list. | — |
| **[Completion](handbook/06.en.md#how-64)** | Mark a task as complete or reopen it and select or defer the next step. | — |
| **[Bulk actions](handbook/05.en.md#how-74)** | Update or move multiple tasks at once. | — |
| **[File drop](handbook/05.en.md#how-75)** | Drop one or more files to create a task from attachments. | — |
| **[Task transfer](handbook/05.en.md#how-74)** | Move a task to a different project. | — |
| **[Undo](handbook/05.en.md#how-74)** | Reverse recently performed editing actions. | — |
| **[Comments](handbook/06.en.md#how-71)** | Add questions, replies, and mentions directly to the task. | — |
| **[Comment to task](handbook/06.en.md#how-71)** | Turn feedback into a linked task. | — |
| **[History](handbook/06.en.md#how-71)** | View the task's change log and progress history. | — |
| **[Activity feed](handbook/06.en.md#how-71)** | See past project activity and return to the related item. | — |
| **[Following](handbook/06.en.md#how-71)** | Get notified when updates happen on selected tasks. | — |
| **[List](handbook/05.en.md#how-53)** | Edit open and completed tasks directly in the list. | — |
| **[Board](handbook/07.en.md#how-72)** | Drag cards between columns to track progress. | — |
| **[Work in progress](handbook/07.en.md#how-72)** | Set limits on how many cards per column and identify excess work on the board or during import. | — |
| **[Table](handbook/07.en.md#how-86)** | Compare and edit fields across columns. | — |
| **[Calendar](handbook/07.en.md#how-86)** | View tasks by date and plan work around them. | — |
| **[Timeline](handbook/07.en.md#how-86)** | Visually plan date ranges, milestones, and dependencies. | — |
| **[Saved views](handbook/07.en.md#how-86)** | Reuse saved filters and sort orders. | — |
| **[Import](handbook/05.en.md#how-75)** | Map CSV, Excel, Planner exports, and pasted tables before importing. | — |
| **[Export](handbook/07.en.md#how-86)** | Download supported views as Excel, CSV, or print them to PDF. | — |

<a id="section-4"></a>

## My Day, calendars and notifications

<details><summary>Screenshot · My Day</summary>

![My Day](images/en-today.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[My Day](handbook/09.en.md#how-92)** | Combine and edit tasks from across projects in one place. | — |
| **[Daily layout](handbook/09.en.md#how-92)** | Display focus, agenda, waiting, and completed blocks, and filter by project. | — |
| **[Daily planning](handbook/09.en.md#how-92)** | Schedule tasks into time blocks with optional buffers around events. | — |
| **[OAuth callback](handbook/09.en.md#how-95)** | Register the public Werft origin followed by `/api/me/planning/oauth/callback` with Google and Microsoft. | `WERFT_URL` |
| **[Calendar sources](handbook/09.en.md#how-95)** | Overlay multiple calendars and determine which sources reserve time. | — |
| **[Calendar encryption](handbook/09.en.md#how-95)** | Encrypt connection details. The key defaults to one derived from WERFT_SECRET. Keep existing settings. | `WERFT_PLAN_KEY` |
| **[Google Calendar](handbook/09.en.md#how-95)** | Connect in daily planning using per-connection OAuth credentials or instance defaults. | `WERFT_PLAN_GOOGLE_CLIENT_ID` `WERFT_PLAN_GOOGLE_CLIENT_SECRET` |
| **[Microsoft and Outlook](handbook/09.en.md#how-95)** | Connect a personal calendar using individual or shared OAuth settings. | `WERFT_PLAN_MICROSOFT_CLIENT_ID` `WERFT_PLAN_MICROSOFT_CLIENT_SECRET` |
| **[ICS and CalDAV input](handbook/09.en.md#how-95)** | Connect external calendar URLs. Only allow additional trusted internal HTTPS hosts when necessary. | `WERFT_PLAN_ALLOW_HOSTS` |
| **[Project subscription](handbook/09.en.md#how-101)** | Generate a personal read-only ICS feed for visible deadlines, events, and milestones. | — |
| **[CalDAV tasks](handbook/09.en.md#how-101)** | Create app credentials, select project lists and My Day, limit write access, and revoke credentials. | — |
| **[Device profile](handbook/09.en.md#how-101)** | Download a CalDAV setup profile for Apple devices. | — |
| **[Inbox](handbook/10.en.md#how-24)** | Review notifications and jump to their source. | — |
| **[Email replies](handbook/10.en.md#how-105)** | Reply to email notifications. Configure email addressing and incoming mail settings. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Reminders](handbook/10.en.md#how-24)** | Set reminders and delay prompt notifications. | — |
| **[Notification rules](handbook/10.en.md#how-24)** | Choose your preferred notification channels and set instance defaults by event. | — |
| **[Push](handbook/10.en.md#how-24)** | Get alerts on supported devices after granting browser permission. Requires HTTPS and outbound internet access. | — |
| **[Immediate email and digests](handbook/10.en.md#how-105)** | Choose to receive individual messages or summary digests. Outgoing email is required. | `SMTP_HOST` |
| **[Digest frequency](handbook/10.en.md#how-105)** | Get a daily or weekly summary on Mondays. | `SMTP_HOST` |

<a id="section-5"></a>

## Files and media

<details><summary>Screenshot · File library</summary>

![File library](images/en-files.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[File library](handbook/11.en.md#how-111)** | Upload files, organize folders, and browse in grid or list view. | `WERFT_MAX_UPLOAD_MB` |
| **[Organization](handbook/11.en.md#how-111)** | Select, sort, move, tag, and batch-edit files. | — |
| **[Saved file views](handbook/11.en.md#how-111)** | Save personal or shared file views. | — |
| **[Text and Markdown](handbook/11.en.md#how-114)** | Create and edit text files and preview Markdown content. | — |
| **[Web links](handbook/11.en.md#how-114)** | Save web pages as linked project materials. | — |
| **[Link history](handbook/11.en.md#how-114)** | Save a changed URL as a new revision and review previous targets. | — |
| **[Link lookup](handbook/11.en.md#how-114)** | Perform title searches and availability checks in administration. | — |
| **[File versions](handbook/11.en.md#how-118)** | Upload file revisions and retain feedback linked to each version. | — |
| **[File comments](handbook/11.en.md#how-118)** | Add comments to a revision and reply to them. | — |
| **[Media preview](handbook/11.en.md#how-118)** | View images, PDFs, audio, and video in the file viewer. | — |
| **[Annotations](handbook/11.en.md#how-118)** | Highlight and discuss specific locations in plans and media, and track them as tasks with preview links. | — |
| **[Office preview](handbook/11.en.md#how-118)** | Convert Office files for viewing, and set limits on file size, page count, and conversion time. | `WERFT_OFFICE_PREVIEW` `WERFT_OFFICE_BIN` `WERFT_PREVIEW_MAX_MB` `WERFT_PREVIEW_MAX_PAGES` `WERFT_PREVIEW_TIMEOUT_S` |
| **[On-site inspections](handbook/11.en.md#how-123)** | Rate checklist items, add photos and notes, and collect signatures directly on the device. | — |
| **[Final inspection record](handbook/11.en.md#how-123)** | Finalize an inspection record and save its PDF to a specified folder. The record cannot be edited afterward. | — |
| **[Defect tracking](handbook/11.en.md#how-123)** | Convert defects and their associated photos into individual tasks. | — |
| **[Local storage](handbook/26.en.md#how-126)** | Store uploads in the app's persistent volume and recover deleted attachments during the retention period. | `WERFT_TRASH_DAYS` |
| **[S3 storage](handbook/26.en.md#how-126)** | Use an existing bucket for uploads. Configure bucket and credentials and check endpoint and region with the provider. | `WERFT_S3_BUCKET` `WERFT_S3_ACCESS_KEY` `WERFT_S3_SECRET_KEY` `WERFT_S3_ENDPOINT` `WERFT_S3_REGION` `WERFT_S3_PREFIX` `WERFT_S3_PATH_STYLE` |
| **[Storage administration](handbook/26.en.md#how-126)** | Choose a local volume or S3 in administration. A bucket configured through the environment fixes the storage backend. | `WERFT_S3_BUCKET` |
| **[External drives](handbook/26.en.md#how-129)** | Enable OneDrive, SharePoint, OpenCloud, Nextcloud, or WebDAV for specific workspaces in administration. | — |
| **[Link or copy files](handbook/26.en.md#how-129)** | Connect a personal drive and select files according to the provider's policies. | — |

<a id="section-6"></a>

## Notes, wiki and journal

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Page tree](handbook/12.en.md#how-131)** | Create, reorder, and move pages and subpages. | — |
| **[Metadata](handbook/12.en.md#how-131)** | Organize notes with dates, tags, templates, and filters. | — |
| **[Collaborative editor](handbook/12.en.md#how-133)** | Write together, format text, and build an outline using headings. | — |
| **[Highlights](handbook/12.en.md#how-133)** | Add callouts, colored text, and emphasis. | — |
| **[Embeds](handbook/12.en.md#how-133)** | Insert media, project files, and links to other pages. | — |
| **[Meeting notes](handbook/12.en.md#how-133)** | Keep reference materials nearby while taking minutes. | — |
| **[Page comments](handbook/12.en.md#how-133)** | Discuss feedback directly on a page. | — |
| **[Versions](handbook/12.en.md#how-133)** | View revisions and restore previous content. | — |
| **[Wiki maintenance](handbook/12.en.md#how-131)** | Check links and page structure. | — |
| **[Wiki home](handbook/12.en.md#how-131)** | Set a home page and search the page tree. | — |
| **[Page reviews](handbook/12.en.md#how-131)** | Assign an owner to review a page. | — |
| **[Backlinks](handbook/12.en.md#how-131)** | Find pages that link to this one and jump directly to sections. | — |
| **[Wiki transfer](handbook/12.en.md#how-143)** | Export page packages and preview ZIP, Markdown, text, HTML, or DOCX imports. | — |
| **[Project journal](handbook/08.en.md#how-144)** | Log feedback and events in chronological order with links to project content. | — |
| **[Journal sharing](handbook/08.en.md#how-144)** | Comment on journal entries, export a running log, and share via link. | — |

<a id="section-7"></a>

## Communication, approvals and decisions

<details><summary>Screenshot · Topics</summary>

![Topics](images/en-topics.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Topics](handbook/13.en.md#how-146)** | Group discussions by subject and turn them into actionable work. | — |
| **[Project chat](handbook/13.en.md#how-146)** | Send messages and tag project members. | — |
| **[Direct and group messages](handbook/13.en.md#how-146)** | Have private or group conversations outside of project topics. | — |
| **[Presence](handbook/13.en.md#how-146)** | View status, read receipts, and typing indicators. | — |
| **[Message capture](handbook/13.en.md#how-146)** | Convert chat messages into trackable work items. | — |
| **[Review requests](handbook/14.en.md#how-151)** | Ask for feedback on tasks, notes, or specific file versions with a message and optional deadline. | — |
| **[Multi-stage approval](handbook/14.en.md#how-151)** | Require one or all reviewers at each stage. If content changes, the approval process stops. | — |
| **[Approval register](handbook/14.en.md#how-151)** | Track pending and completed reviews, results, and versions. | — |
| **[Decisions](handbook/14.en.md#how-151)** | Request a decision and document the result. | — |
| **[Polls](handbook/16.en.md#how-155)** | Gather options and votes, close or reopen polls. | — |
| **[Date polls](handbook/16.en.md#how-155)** | Compare meeting options internally or via a public voting link. | — |

<a id="section-8"></a>

## Requests, forms and mail

<details><summary>Screenshot · Cases</summary>

![Cases](images/en-inbox.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Cases](handbook/15.en.md#how-157)** | Review requests, assign owners, update status, or reject spam. | — |
| **[Case to task](handbook/15.en.md#how-157)** | Turn a request into a work item and locate existing follow-up tasks. | — |
| **[Form builder](handbook/15.en.md#how-159)** | Add questions and fields, preview the form, and open or pause submissions. | — |
| **[Form templates](handbook/15.en.md#how-159)** | Begin with workshop, volunteer, briefing, or service form templates. | — |
| **[Field types](handbook/15.en.md#how-159)** | Capture text, email, phone, dates, numbers, choices, file uploads, confirmations, and consent. | — |
| **[Conditional fields](handbook/15.en.md#how-159)** | Set up sections, required inputs, follow-up questions, and numeric limits. | — |
| **[Email verification](handbook/15.en.md#how-163)** | Confirm a submission after the user opens the email link. Requires an email field and outgoing email. | `SMTP_HOST` |
| **[Spam protection](handbook/15.en.md#how-163)** | Optionally require the browser to solve a local computational challenge. | — |
| **[Field mapping](handbook/15.en.md#how-159)** | Link form answers to due dates, priority, labels, or custom task fields. | — |
| **[Response export](handbook/15.en.md#how-159)** | Download form responses as an Excel file. | — |
| **[Public submissions](handbook/15.en.md#how-159)** | Submit from mobile without project access and get a receipt number. Duplicate submissions are detected. | — |
| **[Status lookup](handbook/15.en.md#how-157)** | View the public progress of a request on the shared status page. | — |
| **[Registration from intake](handbook/15.en.md#how-157)** | Convert form submissions into contact records and event registrations. | — |
| **[Outgoing mail](handbook/15.en.md#how-170)** | Configure SMTP for invitations, login links, notifications, and replies. A host is required to send mail. | `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` |
| **[Mail administration](handbook/15.en.md#how-170)** | Configure and test SMTP and IMAP in the admin panel. Saved settings override the corresponding environment variables. | — |
| **[Project mailbox](handbook/15.en.md#how-172)** | Set both the IMAP host and intake address. A mailbox that supports plus addressing routes messages to specific projects. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` `IMAP_PORT` `IMAP_SECURE` `IMAP_USER` `IMAP_PASSWORD` `IMAP_MAILBOX` `IMAP_POLL_SECONDS` |
| **[Mailbox polling](handbook/15.en.md#how-172)** | Manually poll a configured mailbox or set a polling interval. | `IMAP_POLL_SECONDS` |
| **[Mail threads](handbook/15.en.md#how-172)** | Reply to a case and collect follow-up messages in the same thread. Requires incoming and outgoing mail. | `SMTP_HOST` `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Quarantine](handbook/15.en.md#how-172)** | Review or discard unmatched messages and set retention limits. | `WERFT_QUARANTINE_DAYS` |

<a id="section-9"></a>

## Events and contacts

<details><summary>Screenshot · Project site</summary>

![Project site](images/en-events.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Contacts](handbook/16.en.md#how-176)** | Record people without accounts, including photos, roles, organizations, and contact details. Detect duplicate addresses. | — |
| **[Participants](handbook/16.en.md#how-176)** | Link contacts to tasks and events and track their involvement. | — |
| **[Open roles](handbook/16.en.md#how-176)** | Assign vacant roles and describe contributions to tasks, events, or shifts without granting access. | — |
| **[Contact visibility](handbook/16.en.md#how-176)** | Restrict access to personal details and registrations within a project. | — |
| **[Project site](handbook/16.en.md#how-180)** | Save a location and reuse it for events. | — |
| **[Events](handbook/16.en.md#how-180)** | Schedule or cancel events with times, locations, and agenda items. | — |
| **[Online and hybrid](handbook/16.en.md#how-180)** | Combine a meeting link with a physical venue and join directly. | — |
| **[Run sheets](handbook/16.en.md#how-180)** | Import agenda items and create minute-by-minute schedules with detailed instructions. | — |
| **[Guest list](handbook/16.en.md#how-184)** | Manage registrations and assign guests to groups and meal preferences. | — |
| **[Seating](handbook/16.en.md#how-184)** | Assign registered guests to seats and monitor occupancy. | — |
| **[Table occupancy](handbook/16.en.md#how-184)** | Identify unseated guests and overbooked tables using the guest list and seating plan. | — |
| **[Floor and site plans](handbook/16.en.md#how-184)** | Arrange tables, rows, booths, or equipment on a canvas with an optional background image. | — |
| **[Layout presets](handbook/16.en.md#how-184)** | Start with pre-built layouts like round tables, theater rows, banquet seating, or exhibition booths. | — |
| **[Plan variants](handbook/16.en.md#how-184)** | Copy plans, use them as templates, share them, and export to PDF. | — |
| **[Shifts](handbook/17.en.md#how-190)** | Assign weekly shifts with location, instructions, and required equipment. | — |
| **[Shift responses](handbook/17.en.md#how-190)** | Accept or decline shifts and track unfilled assignments. | — |
| **[Equipment and rentals](handbook/17.en.md#how-192)** | Track quantities, suppliers, dispatch, and returns by event; export data as CSV or Excel. | — |
| **[Return checks](handbook/17.en.md#how-192)** | Count dispatched and returned units; inspect for missing or damaged items. | — |
| **[Suppliers](handbook/17.en.md#how-192)** | Keep a workspace directory of vendors, contacts, logos, terms, and contract dates. | — |
| **[Resources](handbook/17.en.md#how-195)** | Manage project or shared rooms, vehicles, and equipment with quantities and buffer levels. | — |
| **[Bookings](handbook/17.en.md#how-195)** | Verify availability and detect conflicts; release bookings when events are cancelled. | — |

<a id="section-10"></a>

## Reporting, time and costs

<details><summary>Screenshot · Budget lines</summary>

![Budget lines](images/en-budget.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Goals](handbook/18.en.md#how-197)** | Log measures, units, baselines, targets, deadlines, and owners. | — |
| **[Progress](handbook/18.en.md#how-197)** | Track dated measurements and explain goal status. | — |
| **[Risks](handbook/18.en.md#how-197)** | Evaluate root causes, potential events, and impacts; track mitigation actions. | — |
| **[Status report](handbook/08.en.md#how-200)** | Combine tasks, milestones, decisions, risks, budget, and upcoming events for printing or PDF export. | — |
| **[Baseline](handbook/08.en.md#how-200)** | Record dates and compare subsequent changes, additions, and deletions. | — |
| **[Budget lines](handbook/17.en.md#how-202)** | Group planned amounts by category and link to tasks. | — |
| **[Amount basis](handbook/17.en.md#how-202)** | Select net or gross amounts when setting project budgets. | — |
| **[Commitments](handbook/17.en.md#how-202)** | Include open commitments when viewing remaining funds. | — |
| **[Expenses](handbook/17.en.md#how-202)** | Log actual costs with supporting files and review variances. | — |
| **[Task costs](handbook/17.en.md#how-202)** | Assign costs and effort to budget items and record time costs as expenses. | — |
| **[Hourly rates](handbook/18.en.md#how-207)** | Set rates to convert approved time into costs. | — |
| **[Timer](handbook/18.en.md#how-207)** | Track time on a task and save a draft when the timer stops. | — |
| **[Time entries](handbook/18.en.md#how-207)** | Manually record duration, activity, and notes, then submit drafts together. | — |
| **[Hour allowance](handbook/18.en.md#how-207)** | Track monthly hour allowances, usage, and warnings. | — |
| **[Billing details](handbook/18.en.md#how-207)** | Log the client, cost center, and billable status for time entries. | — |
| **[Timesheets](handbook/18.en.md#how-207)** | Review time entries, explain corrections, and release reports. | — |
| **[Cross-project time](handbook/18.en.md#how-207)** | Check time entries across projects and control who can view them. | — |
| **[Effort estimates](handbook/18.en.md#how-214)** | Split hours among assignees or assign full effort to a single person. | — |
| **[Availability](handbook/18.en.md#how-214)** | Factor in work patterns, absences, and calendar availability. | — |
| **[Workload](handbook/18.en.md#how-214)** | Enable capacity planning in the workspace and compare capacity against planned work. | — |
| **[Working days](handbook/18.en.md#how-214)** | Use work calendars, public holidays, and buffers when scheduling. | — |

<a id="section-11"></a>

## Automation and workflow templates

<details><summary>Screenshot · Custom rules</summary>

![Custom rules](images/en-rule.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Routing](handbook/19.en.md#how-218)** | Assign requests by form, source, or answer to an area or owner. | — |
| **[First response](handbook/19.en.md#how-218)** | Remind owners to respond to unattended cases after a set number of working days. | — |
| **[Deadline monitoring](handbook/19.en.md#how-218)** | Remind reviewers of overdue approvals and decisions and escalate when necessary. | — |
| **[Task bundles](handbook/19.en.md#how-221)** | Create a task and checklist with one click. | — |
| **[Ready to start](handbook/19.en.md#how-221)** | Set status or labels and mark work as ready once predecessors complete. | — |
| **[Draft review](handbook/19.en.md#how-221)** | Create a review task for a newly uploaded revision. | — |
| **[Change requests](handbook/19.en.md#how-221)** | Generate linked follow-up tasks when reviewers request changes. | — |
| **[Handover](handbook/19.en.md#how-221)** | Review task details and write a handover note with the next step. | — |
| **[Advance reminder](handbook/19.en.md#how-221)** | Remind team members about pending preparation before a milestone. | — |
| **[Volunteer assignments](handbook/19.en.md#how-218)** | Turn a volunteer form into an assignment. | — |
| **[Debrief](handbook/19.en.md#how-221)** | Build a review bundle with a deadline set after a milestone. | — |
| **[Budget checks](handbook/19.en.md#how-218)** | Request a review of commitments that exceed thresholds or planned amounts. | — |
| **[Service follow-up](handbook/19.en.md#how-218)** | Alert staff to an overdue external response and save a draft note. | — |
| **[Custom rules](handbook/19.en.md#how-231)** | Combine triggers with list, area, or label conditions and up to three actions. | — |
| **[Rule actions](handbook/19.en.md#how-231)** | Set owners, due dates, labels, or columns; notify people or create follow-up tasks. | — |
| **[Rule preview](handbook/19.en.md#how-231)** | Review triggers, conditions, and actions before activating a rule. | — |
| **[Rule history](handbook/19.en.md#how-231)** | Pause rules, view execution logs, and retry failed runs. | — |

<a id="section-12"></a>

## Access and external collaboration

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Project roles](handbook/01.en.md#how-235)** | Assign appropriate permissions to project leads, members, and guests. | — |
| **[Access explanation](handbook/20.en.md#how-236)** | See why a user can view an item and what restrictions are in place. | — |
| **[Guest access](handbook/21.en.md#how-237)** | Invite specific guests and restrict them to certain tools or areas. | — |
| **[Named invitations](handbook/21.en.md#how-237)** | Invite individual guests and update or remove their access later. | — |
| **[Guest view](handbook/21.en.md#how-237)** | Show key materials, next steps, and pending reviews at entry. | — |
| **[Project links](handbook/21.en.md#how-237)** | Give view, comment, or edit rights to a project or specific areas via link. | — |
| **[Item links](handbook/21.en.md#how-241)** | Share individual pages, journals, plans, and run sheets. | — |
| **[Sharing policy](handbook/21.en.md#how-241)** | Decide who can create links or pause sharing for the project. | — |
| **[Guest co-editing](handbook/21.en.md#how-241)** | Allow named visitors without accounts to co-edit a page using an edit link. | — |
| **[File sharing](handbook/21.en.md#how-241)** | Share specific files and folders externally and manage the links. | — |
| **[Pinned file version](handbook/21.en.md#how-241)** | Let a file link follow the current version or stay with a selected one. | — |
| **[Task sharing](handbook/21.en.md#how-241)** | Select which properties and files a shared task displays. | — |
| **[Share preview](handbook/21.en.md#how-241)** | Review who is visible, comments, subtasks, and properties before sharing. | — |
| **[Link protection](handbook/21.en.md#how-237)** | Set expiration dates and passwords for shared links or remove access. | — |
| **[Guest branding](handbook/21.en.md#how-237)** | Customize the look of external pages. | — |
| **[Chat contacts](handbook/20.en.md#how-236)** | Choose who guests and external users can message. | — |
| **[External access](handbook/21.en.md#how-250)** | Review and manage invitations, guests, shared links, calendar feeds, and webhooks; revoke access individually. | — |
| **[Emergency lock](handbook/21.en.md#how-250)** | Preview and suspend external project access with a logged reason. | — |
| **[Administrative emergency access](handbook/21.en.md#how-250)** | Identify projects without a project lead and document justified access. | — |
| **[Policies](handbook/20.en.md#how-236)** | Control guests, public links, API access, AI, and external storage at the workspace level. | — |

<a id="section-13"></a>

## Integrations and interfaces

| Feature | What it does | Environment |
| --- | --- | --- |
| **[API access](handbook/25.en.md#how-254)** | Generate and revoke personal tokens with read or write permissions. | — |
| **[MCP](handbook/25.en.md#how-254)** | Connect agents via `/mcp` using an API token that restricts read and write access. | — |
| **[MCP read tools](handbook/25.en.md#how-254)** | List and view projects and tasks, search content, and read My Day. | — |
| **[MCP write tools](handbook/25.en.md#how-254)** | With write permissions, create or update tasks, add comments, and append checklist items. | — |
| **[Webhooks](handbook/25.en.md#how-258)** | Send events to HTTPS endpoints and verify signatures. Disable private targets in production. | `WERFT_WEBHOOK_ALLOW_PRIVATE` |
| **[Microsoft Teams](handbook/25.en.md#how-258)** | Post project events to a channel using its webhook URL in Werft. | — |
| **[Google Chat](handbook/25.en.md#how-258)** | Connect a Google Chat space using its webhook. | — |
| **[Slack](handbook/25.en.md#how-258)** | Send notifications to a channel using an incoming webhook. | — |
| **[Workspace channel](handbook/25.en.md#how-258)** | Set a common notification destination across projects. | — |
| **[Jira](handbook/25.en.md#how-263)** | Configure read access to Jira Cloud or Data Center in administration and link or import issues. | — |
| **[KaBa import](handbook/05.en.md#how-75)** | Preview imported work and check for unsupported elements. | — |
| **[Service accounts](handbook/26.en.md#how-129)** | Manage shared drive connections for projects and restrict access. | — |

<a id="section-14"></a>

## AI assistant and tools

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Providers and models](handbook/25.en.md#how-266)** | Set up an OpenAI-compatible provider, Azure OpenAI, or the Claude API in Administration and select models. Review the workspace policy. | — |
| **[Model routing](handbook/25.en.md#how-266)** | Choose models for assistance, reading, writing, planning, and background tasks. | — |
| **[Assistant permissions](handbook/25.en.md#how-266)** | Restrict access to chat, mentions, and journal tools to specific users. | — |
| **[Assistant chat](handbook/25.en.md#how-266)** | Ask questions directly or mention the assistant in supported conversations. | — |
| **[Writing help](handbook/25.en.md#how-270)** | Revise selected text and propose alternative phrasing. | — |
| **[Summaries](handbook/25.en.md#how-270)** | Generate summaries of tasks, notes, and project progress. | — |
| **[Task suggestions](handbook/25.en.md#how-270)** | Suggest next steps or extract tasks from text and review them before applying. | — |
| **[File analysis](handbook/25.en.md#how-270)** | Use supported files as context for responses and analysis. | — |
| **[PDF text extraction](handbook/25.en.md#how-270)** | Extract text from PDFs. A custom executable path requires a server override. | `WERFT_PDFTOTEXT_BIN` |
| **[Project planning](handbook/25.en.md#how-275)** | Create a plan from a description and supporting materials. | — |
| **[Agenda drafting](handbook/25.en.md#how-275)** | Create a meeting agenda based on project context. | — |
| **[Minutes](handbook/25.en.md#how-275)** | Convert meeting content into draft minutes. | — |
| **[Report drafting](handbook/25.en.md#how-275)** | Combine project facts into a draft status report. | — |
| **[AI status assessment](handbook/25.en.md#how-275)** | Generate a status assessment from deadlines, milestones, and pending decisions. | — |
| **[AI journal](handbook/25.en.md#how-275)** | Turn project activity into journal notes and recurring summaries. | — |
| **[Form drafting](handbook/25.en.md#how-281)** | Suggest questions and structure for a new form. | — |
| **[Form analysis](handbook/25.en.md#how-281)** | Summarize and analyze form responses. | — |
| **[Intake triage](handbook/25.en.md#how-281)** | Classify incoming requests and assign follow-up actions. | — |
| **[Reply drafting](handbook/25.en.md#how-281)** | Draft a reply using selected context and review it before sending. | — |

<a id="section-15"></a>

## Administration and privacy

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Account management](handbook/23.en.md#how-2)** | Manage profiles, memberships, email settings, password changes, and active sessions. | — |
| **[Delegation](handbook/23.en.md#how-2)** | Assign specific responsibilities, such as managing users or viewing the audit log. | — |
| **[OpenID Connect](handbook/26.en.md#how-287)** | Set up multiple identity providers with custom sign-in labels. | — |
| **[SAML](handbook/26.en.md#how-287)** | Configure organization sign-in using an identity provider and signing certificate. | — |
| **[SCIM](handbook/26.en.md#how-287)** | Generate workspace credentials for automated provisioning and deactivation. | — |
| **[Personal data export](handbook/23.en.md#how-290)** | Export your own data or arrange an administrative export. | — |
| **[Account deletion](handbook/23.en.md#how-290)** | Review the consequences and delete an account personally or as an administrator. | — |
| **[Branding](handbook/23.en.md#how-2)** | Customize branding, images, and available templates. | — |
| **[Industry settings](handbook/23.en.md#how-2)** | Select which industries appear in the template catalog. | — |
| **[Case retention](handbook/15.en.md#how-172)** | Define retention periods for requests and purge expired records. | — |
| **[Audit log](handbook/23.en.md#how-290)** | View, filter, and export activity. The default retention period is 365 days. | `WERFT_AUDIT_DAYS` |
| **[Delivery log](handbook/23.en.md#how-290)** | Check deliveries and failures, and set retention and subject logging. The default stack does not include these overrides. | `WERFT_DELIVERY_DAYS` `WERFT_DELIVERY_SUBJECTS` |
| **[Security alerts](handbook/23.en.md#how-290)** | Set up alert notifications and recipients in Administration. Requires outgoing email. The default stack does not include these two overrides. | `WERFT_SECURITY_ALERTS` `WERFT_SECURITY_ALERT_TO` |

<a id="section-16"></a>

## Installation and operations

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Required settings](handbook/26.en.md#how-1)** | Compose requires the browser-facing URL, a persistent app secret, and the database password. | `WERFT_URL` `WERFT_SECRET` `DB_PASSWORD` |
| **[Docker and Portainer](handbook/26.en.md#how-1)** | Use the pinned Compose version or set the image to ghcr.io/struexio/werft:latest for the newest stable release. | `WERFT_IMAGE` |
| **[Ports](handbook/26.en.md#how-1)** | Change the host port, for example to 9080. The container uses port 3000. Include the browser-facing port in the URL. | `WERFT_PORT` `WERFT_URL` |
| **[Reverse proxy](handbook/26.en.md#how-1)** | Configure trusted proxies, client IP headers, and additional trusted origins as needed. | `WERFT_TRUSTED_PROXIES` `WERFT_CLIENT_IP_HEADER` `WERFT_TRUSTED_ORIGINS` |
| **[Database](handbook/26.en.md#how-302)** | Configure the PostgreSQL database, user, and per-process connection pool. | `DB_DATABASE` `DB_USERNAME` `WERFT_DB_POOL` |
| **[External database](handbook/26.en.md#how-302)** | Use a connection URL or individual fields for custom server configuration, and optionally enable TLS with a CA file. The default setup uses internal PostgreSQL. | `DATABASE_URL` `DB_HOST` `DB_PORT` `DB_SSLMODE` `DB_SSL_CA` |
| **[Backups](handbook/26.en.md#how-304)** | Back up the database and local files on startup and daily. Set the time, time zone, and retention period. | `BACKUP_TIME` `TZ` `BACKUP_KEEP_DAYS` |
| **[Backup status](handbook/26.en.md#how-304)** | Monitor a separately mounted status file from a custom backup job. The included service does not create it. | `WERFT_BACKUP_STATUS_FILE` |
| **[Operations dashboard](handbook/26.en.md#how-306)** | View service health, storage usage, limits, and mailbox polling status. | — |
| **[Upload limits](handbook/26.en.md#how-306)** | Review effective limits for attachments, forms, images, imports, and email. | — |
| **[Retention preview](handbook/26.en.md#how-306)** | Preview the impact of shorter retention periods before making changes. | — |
| **[Prometheus](handbook/26.en.md#how-306)** | Configure /metrics access in administration or set a fixed bearer token. | `WERFT_METRICS_TOKEN` |
| **[Readiness](handbook/26.en.md#how-306)** | Check readiness and version at /api/health/ready. Allow traffic to drain during shutdown. | `WERFT_SHUTDOWN_DRAIN_SECONDS` |
| **[Native server](handbook/26.en.md#how-302)** | Configure data and public directories, display version and runtime mode. The official image sets these values. | `WERFT_DATA_DIR` `WERFT_PUBLIC_DIR` `WERFT_VERSION` `NODE_ENV` |
