# Werft feature guide

[Deutsch](features.de.md) · [Operations guide](operations.md) · [Environment template](../.env.example) · [Docker Compose](../docker-compose.yml) · [User manual](index.md)

Project leads can enable additional project tools. Your role, area permissions and workspace policies also determine which features are visible.

**Reading the configuration column** · The default installation requires `WERFT_URL`, `WERFT_SECRET` and `DB_PASSWORD`. A dash means no additional environment variable is specific to the feature. Integrations may still need credentials in the interface. The column includes both connection requirements and optional defaults or limits. Enter values in a private `.env` or as Portainer stack variables and redeploy. Settings marked for custom server configurations are outside the standard Compose stack.

**Getting started** · You can also configure mail in instance administration. Set up AI, Jira, identity providers and external drives in Werft. The AI assistant requires your own provider. Review which content you may send to the provider before enabling it.

## Contents

1. [Getting started and personal preferences](#section-1)
2. [Workspaces and projects](#section-2)
3. [Tasks and views](#section-3)
4. [My Day, calendars and notifications](#section-4)
5. [Files and media](#section-5)
6. [Notes, wiki and journal](#section-6)
7. [Communication, approvals and decisions](#section-7)
8. [Requests, forms and mail](#section-8)
9. [Events and contacts](#section-9)
10. [Reporting, time and costs](#section-10)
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
| **[Initial setup](handbook/26.en.md#how-1)** | Create the first account and workspace. Find the generated key in the private app log unless you set one. | `WERFT_SETUP_KEY` `WERFT_ADMIN_EMAIL` |
| **[Instance name](handbook/23.en.md#how-2)** | Name the installation for members. | `WERFT_INSTANCE_NAME` |
| **[Language](handbook/02.en.md#how-3)** | Choose German or English. The server default covers email and users without a preference. | `WERFT_LANGUAGE` |
| **[Sign-in](handbook/02.en.md#how-4)** | Use email and password, accept invitations or recover account access. | — |
| **[Sign-in link](handbook/02.en.md#how-4)** | Request an email link to sign in without a password. Requires outgoing mail. | `SMTP_HOST` |
| **[Reauthentication](handbook/02.en.md#how-4)** | Confirm sensitive account changes with a password or fresh sign-in link. | — |
| **[Passkeys](handbook/02.en.md#how-7)** | Register and remove device credentials for sign-in. | — |
| **[Company sign-in](handbook/02.en.md#how-7)** | Connect an account to a configured identity provider. | — |
| **[Profile](handbook/02.en.md#how-3)** | Edit display name, profile photo and account details. | — |
| **[Appearance](handbook/02.en.md#how-3)** | Adjust display preferences and the task detail layout. | — |
| **[Install as an app](handbook/02.en.md#how-3)** | Launch Werft from a home screen or desktop and work on mobile. | — |
| **[Lobby](handbook/03.en.md#how-12)** | Organize project cards into folders. | — |
| **[Lobby widgets](handbook/03.en.md#how-13)** | Choose content, layout and backgrounds for personal dashboards. | — |
| **[Personal cards](handbook/03.en.md#how-13)** | Use notes, a clock and the configured assistant as widgets. | — |
| **[Portfolio status](handbook/03.en.md#how-13)** | Surface news, waiting requests, tasks and events across projects. | — |
| **[Quick entry and drop zone](handbook/03.en.md#how-13)** | Capture work and drop materials from the lobby. | — |
| **[Portfolio timeline](handbook/03.en.md#how-12)** | Compare project schedules on one timeline. | — |
| **[Switcher](handbook/09.en.md#how-18)** | Jump between projects and return to recent work. | — |
| **[Command palette](handbook/09.en.md#how-18)** | Find and run commands or navigate using the keyboard. | — |
| **[Keyboard shortcuts](handbook/27.en.md#how-20)** | Open the shortcut reference and perform frequent actions without a mouse. | — |
| **[Offline status](handbook/24.en.md#how-21)** | See the last loaded state and synchronize queued changes when connectivity returns. | — |
| **[Save status](handbook/24.en.md#how-21)** | Spot pending saves and conflicting edits. | — |
| **[Search](handbook/09.en.md#how-18)** | Filter content and activity and open results in context. | — |
| **[Hints and help](handbook/10.en.md#how-24)** | See suggested next steps, mute hints or open help. | — |

<a id="section-2"></a>

## Workspaces and projects

<details><summary>Screenshot · Project statistics</summary>

![Project statistics](images/en-overview.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Workspaces](handbook/23.en.md#how-25)** | Create, configure and retire separate collections of projects. | — |
| **[Workspace lifecycle](handbook/23.en.md#how-25)** | Manage workspaces and review affected content before deletion. | — |
| **[Teams](handbook/23.en.md#how-25)** | Group members and manage access through teams. | — |
| **[Team import](handbook/23.en.md#how-25)** | Use a team to add multiple project members. | — |
| **[Team archive](handbook/23.en.md#how-25)** | Archive inactive teams and find them in administration. | — |
| **[Invitations](handbook/23.en.md#how-25)** | Copy or email invitation links and manage pending members. | — |
| **[New projects](handbook/03.en.md#how-12)** | Start from scratch or a plan and choose dates and appearance. | — |
| **[Project statistics](handbook/08.en.md#how-32)** | Compare progress, open work and overdue items through project metrics. | — |
| **[Purpose and phase](handbook/04.en.md#how-33)** | Show a purpose statement and distinguish planned, active and completed projects. | — |
| **[Data notice](handbook/04.en.md#how-33)** | Display guidance on data that should stay out of a project. | — |
| **[Template catalog](handbook/22.en.md#how-35)** | Preview plans by industry or use case. | — |
| **[Project plan](handbook/22.en.md#how-35)** | Customize building blocks, roles and date anchors in a template. | — |
| **[Custom templates](handbook/22.en.md#how-35)** | Save reusable building blocks and project templates. | — |
| **[Template checks](handbook/22.en.md#how-35)** | Review potentially sensitive template content before sharing. | — |
| **[Template versions](handbook/22.en.md#how-35)** | Publish a workspace template and keep subsequent edits as a draft. | — |
| **[Duplication](handbook/22.en.md#how-35)** | Use an existing project as a starting point. | — |
| **[Project transfer](handbook/23.en.md#how-25)** | Move a project to another workspace. | — |
| **[Project design](handbook/04.en.md#how-33)** | Choose a cover, colors, symbols and project header. | — |
| **[Project tools](handbook/04.en.md#how-33)** | Enable relevant modules and organize the toolbar. | — |
| **[Overview](handbook/08.en.md#how-32)** | Arrange metrics, pins, pending feedback and tool widgets. | — |
| **[Project status](handbook/08.en.md#how-32)** | Describe progress and concerns with a short explanation. | — |
| **[Signals](handbook/08.en.md#how-32)** | Spot blocked work and pending decisions. | — |
| **[Areas](handbook/20.en.md#how-47)** | Organize content in ordered areas and subareas. | — |
| **[Area coordination](handbook/20.en.md#how-47)** | Delegate responsibility for a specific area's team and subareas. | — |
| **[Visibility](handbook/20.en.md#how-47)** | Restrict team access and keep personal content in a private area. | — |
| **[Moving content](handbook/20.en.md#how-47)** | Move tasks, files, pages, topics, contacts and requests and review access changes. | — |
| **[Archive](handbook/22.en.md#how-51)** | Remove finished projects from active views and reopen them. | — |
| **[Trash](handbook/22.en.md#how-51)** | Review deleted projects and content, restore them or remove them permanently. | — |

<a id="section-3"></a>

## Tasks and views

<details><summary>Screenshot · Quick capture</summary>

![Quick capture](images/en-list.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Quick capture](handbook/05.en.md#how-53)** | Enter tasks inline, paste text or turn files into tasks. | — |
| **[Lists and sections](handbook/05.en.md#how-53)** | Group, sort and drag tasks into order. | — |
| **[List design](handbook/05.en.md#how-53)** | Choose list colors, symbols and visible information. | — |
| **[Assignment](handbook/05.en.md#how-56)** | Record owners, participants and contacts without a Werft account. | — |
| **[Labels and priority](handbook/05.en.md#how-56)** | Categorize work and rank urgency. | — |
| **[Task keys](handbook/05.en.md#how-56)** | Find tasks by project prefix and number and copy direct links. | — |
| **[Custom fields](handbook/06.en.md#how-59)** | Capture structured data and display it in views. | — |
| **[Description](handbook/06.en.md#how-59)** | Collaborate on formatted text, links and embedded material. | — |
| **[Code blocks](handbook/06.en.md#how-59)** | Format code and copy a whole block. | — |
| **[Task design](handbook/06.en.md#how-59)** | Distinguish tasks with images, symbols and colors. | — |
| **[Detail view](handbook/06.en.md#how-59)** | Open tasks in a docked panel or full screen and navigate their details. | — |
| **[Checklists](handbook/06.en.md#how-64)** | Tick off steps and track outstanding items. | — |
| **[Subtasks](handbook/06.en.md#how-64)** | Break larger tasks into separately managed pieces. | — |
| **[Scheduling](handbook/06.en.md#how-66)** | Set start dates, deadlines, durations and milestones. | — |
| **[Event-relative dates](handbook/06.en.md#how-66)** | Move due dates with an event or detach them. | — |
| **[Recurrence](handbook/06.en.md#how-66)** | Set rules for recurring tasks and their next dates. | — |
| **[Dependencies](handbook/06.en.md#how-69)** | Link predecessors and successors and identify blocked tasks. | — |
| **[Related items](handbook/06.en.md#how-69)** | Connect related tasks and project content. | — |
| **[Quotes](handbook/06.en.md#how-71)** | Keep statements with their context and source in a task. | — |
| **[Workflow rules](handbook/07.en.md#how-72)** | Define list-specific states and prerequisites for column changes. | — |
| **[Completion](handbook/06.en.md#how-64)** | Complete or reopen work and choose or defer the next step. | — |
| **[Bulk actions](handbook/05.en.md#how-74)** | Update or move multiple tasks together. | — |
| **[File drop](handbook/05.en.md#how-75)** | Drop one or more files to create work from attachments. | — |
| **[Task transfer](handbook/05.en.md#how-74)** | Transfer tasks to a different project. | — |
| **[Undo](handbook/05.en.md#how-74)** | Reverse supported editing actions. | — |
| **[Comments](handbook/06.en.md#how-71)** | Keep questions, replies and mentions with the task. | — |
| **[Comment to task](handbook/06.en.md#how-71)** | Turn feedback into a linked task. | — |
| **[History](handbook/06.en.md#how-71)** | Review changes and progress in the task log. | — |
| **[Activity feed](handbook/06.en.md#how-71)** | Load earlier project activity and return to the associated item. | — |
| **[Following](handbook/06.en.md#how-71)** | Subscribe to updates on selected tasks. | — |
| **[List](handbook/05.en.md#how-53)** | Edit open and completed work inline. | — |
| **[Board](handbook/07.en.md#how-72)** | Move cards between columns to track status. | — |
| **[Work in progress](handbook/07.en.md#how-72)** | Set limits for cards per column and spot excess work on the board or during import. | — |
| **[Table](handbook/07.en.md#how-86)** | Compare and edit fields in columns. | — |
| **[Calendar](handbook/07.en.md#how-86)** | Review tasks by date and schedule work. | — |
| **[Timeline](handbook/07.en.md#how-86)** | Plan date ranges, milestones and dependencies visually. | — |
| **[Saved views](handbook/07.en.md#how-86)** | Reuse filters and sort orders. | — |
| **[Import](handbook/05.en.md#how-75)** | Map CSV, Excel, Planner exports and pasted tables before importing. | — |
| **[Export](handbook/07.en.md#how-86)** | Download supported views as Excel or CSV or print them to PDF. | — |

<a id="section-4"></a>

## My Day, calendars and notifications

<details><summary>Screenshot · My Day</summary>

![My Day](images/en-today.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[My Day](handbook/09.en.md#how-92)** | Gather and edit tasks across projects. | — |
| **[Daily layout](handbook/09.en.md#how-92)** | Show focus, agenda, waiting and completed blocks and filter them by project. | — |
| **[Daily planning](handbook/09.en.md#how-92)** | Schedule tasks in time blocks and allow buffers around events. | — |
| **[OAuth callback](handbook/09.en.md#how-95)** | Register the public Werft origin followed by `/api/me/planning/oauth/callback` with Google and Microsoft. | `WERFT_URL` |
| **[Calendar sources](handbook/09.en.md#how-95)** | Overlay calendars and decide which sources reserve time. | — |
| **[Calendar encryption](handbook/09.en.md#how-95)** | Protect connection details. The key defaults to one derived from WERFT_SECRET. Preserve existing settings. | `WERFT_PLAN_KEY` |
| **[Google Calendar](handbook/09.en.md#how-95)** | Connect in daily planning using per-connection OAuth credentials or instance defaults. | `WERFT_PLAN_GOOGLE_CLIENT_ID` `WERFT_PLAN_GOOGLE_CLIENT_SECRET` |
| **[Microsoft and Outlook](handbook/09.en.md#how-95)** | Connect a personal calendar using individual or shared OAuth settings. | `WERFT_PLAN_MICROSOFT_CLIENT_ID` `WERFT_PLAN_MICROSOFT_CLIENT_SECRET` |
| **[ICS and CalDAV input](handbook/09.en.md#how-95)** | Connect external calendar URLs. Only allow additional trusted internal HTTPS hosts when necessary. | `WERFT_PLAN_ALLOW_HOSTS` |
| **[Project subscription](handbook/09.en.md#how-101)** | Generate a personal read-only ICS feed for visible deadlines, events and milestones. | — |
| **[CalDAV tasks](handbook/09.en.md#how-101)** | Create app credentials, select project lists and My Day, limit write access and revoke credentials. | — |
| **[Device profile](handbook/09.en.md#how-101)** | Download a CalDAV setup profile for Apple devices. | — |
| **[Inbox](handbook/10.en.md#how-24)** | Review notifications and jump to their source. | — |
| **[Email replies](handbook/10.en.md#how-105)** | Reply to notifications by email. Configure plus addressing and incoming mail. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Reminders](handbook/10.en.md#how-24)** | Set reminders and postpone prompts. | — |
| **[Notification rules](handbook/10.en.md#how-24)** | Choose personal channels and instance defaults by event. | — |
| **[Push](handbook/10.en.md#how-24)** | Receive alerts on supported devices after granting browser permission. Requires HTTPS and outbound connectivity. | — |
| **[Immediate email and digests](handbook/10.en.md#how-105)** | Select individual messages or summaries. Requires outgoing mail below. | `SMTP_HOST` |
| **[Digest frequency](handbook/10.en.md#how-105)** | Receive a summary daily or weekly on Monday. | `SMTP_HOST` |

<a id="section-5"></a>

## Files and media

<details><summary>Screenshot · File library</summary>

![File library](images/en-files.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[File library](handbook/11.en.md#how-111)** | Upload files, organize folders and browse a grid or list. | `WERFT_MAX_UPLOAD_MB` |
| **[Organization](handbook/11.en.md#how-111)** | Select, sort, move, tag and batch-edit files. | — |
| **[Saved file views](handbook/11.en.md#how-111)** | Save personal or shared file views. | — |
| **[Text and Markdown](handbook/11.en.md#how-114)** | Create and edit text files and preview Markdown. | — |
| **[Web links](handbook/11.en.md#how-114)** | Save web pages as linked project material. | — |
| **[Link history](handbook/11.en.md#how-114)** | Save a changed URL as a new revision and review previous targets. | — |
| **[Link lookup](handbook/11.en.md#how-114)** | Allow title lookup and availability checks in administration. | — |
| **[File versions](handbook/11.en.md#how-118)** | Upload revisions and keep feedback attached to the relevant version. | — |
| **[File comments](handbook/11.en.md#how-118)** | Attach comments to a revision and follow replies. | — |
| **[Media preview](handbook/11.en.md#how-118)** | Review images, PDFs, audio and video in the file viewer. | — |
| **[Annotations](handbook/11.en.md#how-118)** | Mark and discuss positions in plans and media and track them as tasks with previews. | — |
| **[Office preview](handbook/11.en.md#how-118)** | Convert Office files for viewing and limit size, page count and conversion time. | `WERFT_OFFICE_PREVIEW` `WERFT_OFFICE_BIN` `WERFT_PREVIEW_MAX_MB` `WERFT_PREVIEW_MAX_PAGES` `WERFT_PREVIEW_TIMEOUT_S` |
| **[On-site inspections](handbook/11.en.md#how-123)** | Rate checklist items, add photos and notes and collect signatures on the device. | — |
| **[Final inspection record](handbook/11.en.md#how-123)** | Finalize a record and store its PDF in the selected folder. It can no longer be edited. | — |
| **[Defect tracking](handbook/11.en.md#how-123)** | Turn defects and their photos into individual tasks. | — |
| **[Local storage](handbook/26.en.md#how-126)** | Keep uploads on the persistent app volume and recover deleted attachments during the retention period. | `WERFT_TRASH_DAYS` |
| **[S3 storage](handbook/26.en.md#how-126)** | Use an existing bucket for uploads. Configure bucket and credentials and check endpoint and region with the provider. | `WERFT_S3_BUCKET` `WERFT_S3_ACCESS_KEY` `WERFT_S3_SECRET_KEY` `WERFT_S3_ENDPOINT` `WERFT_S3_REGION` `WERFT_S3_PREFIX` `WERFT_S3_PATH_STYLE` |
| **[Storage administration](handbook/26.en.md#how-126)** | Choose a local volume or S3 in administration. A bucket configured through the environment fixes the storage backend. | `WERFT_S3_BUCKET` |
| **[External drives](handbook/26.en.md#how-129)** | Enable OneDrive, SharePoint, OpenCloud, Nextcloud or WebDAV for selected workspaces in administration. | — |
| **[Link or copy files](handbook/26.en.md#how-129)** | Connect a personal drive and select files under the provider policy. | — |

<a id="section-6"></a>

## Notes, wiki and journal

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Page tree](handbook/12.en.md#how-131)** | Create, reorder and move pages and subpages. | — |
| **[Metadata](handbook/12.en.md#how-131)** | Organize notes with dates, tags, templates and filters. | — |
| **[Collaborative editor](handbook/12.en.md#how-133)** | Write together, format text and build an outline from headings. | — |
| **[Highlights](handbook/12.en.md#how-133)** | Add callouts, text colors and highlights. | — |
| **[Embeds](handbook/12.en.md#how-133)** | Insert media, project material and links to other pages. | — |
| **[Meeting notes](handbook/12.en.md#how-133)** | Keep reference material beside the page while taking minutes. | — |
| **[Page comments](handbook/12.en.md#how-133)** | Discuss feedback in the context of a page. | — |
| **[Versions](handbook/12.en.md#how-133)** | Inspect revisions and recover earlier content. | — |
| **[Wiki maintenance](handbook/12.en.md#how-131)** | Review links and page structure. | — |
| **[Wiki home](handbook/12.en.md#how-131)** | Choose a home page and search the page tree. | — |
| **[Page reviews](handbook/12.en.md#how-131)** | Assign an owner to review a page. | — |
| **[Backlinks](handbook/12.en.md#how-131)** | Find incoming page links and link directly to sections. | — |
| **[Wiki transfer](handbook/12.en.md#how-143)** | Export page packages and preview ZIP, Markdown, text, HTML or DOCX imports. | — |
| **[Project journal](handbook/08.en.md#how-144)** | Record feedback and events chronologically with links to project content. | — |
| **[Journal sharing](handbook/08.en.md#how-144)** | Comment on entries, export a running log and share by link. | — |

<a id="section-7"></a>

## Communication, approvals and decisions

<details><summary>Screenshot · Topics</summary>

![Topics](images/en-topics.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Topics](handbook/13.en.md#how-146)** | Organize discussions by subject and convert outcomes into work. | — |
| **[Project chat](handbook/13.en.md#how-146)** | Exchange messages and mention project participants. | — |
| **[Direct and group messages](handbook/13.en.md#how-146)** | Hold private and group conversations outside project topics. | — |
| **[Presence](handbook/13.en.md#how-146)** | See status, read receipts and typing activity. | — |
| **[Message capture](handbook/13.en.md#how-146)** | Turn chat messages into trackable work. | — |
| **[Review requests](handbook/14.en.md#how-151)** | Send tasks, notes or specific file versions for review with a message and optional deadline. | — |
| **[Multi-stage approval](handbook/14.en.md#how-151)** | Require one or all reviewers at each stage. Content changes stop the active procedure. | — |
| **[Approval register](handbook/14.en.md#how-151)** | Track outstanding and completed reviews, outcomes and versions. | — |
| **[Decisions](handbook/14.en.md#how-151)** | Request a decision and record the outcome. | — |
| **[Polls](handbook/16.en.md#how-155)** | Collect options and votes, close polls and reopen them. | — |
| **[Date polls](handbook/16.en.md#how-155)** | Compare meeting options internally or through a public voting link. | — |

<a id="section-8"></a>

## Requests, forms and mail

<details><summary>Screenshot · Cases</summary>

![Cases](images/en-inbox.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Cases](handbook/15.en.md#how-157)** | Triage requests, assign owners, change status or reject spam. | — |
| **[Case to task](handbook/15.en.md#how-157)** | Create work linked to the original request and find existing follow-up tasks. | — |
| **[Form builder](handbook/15.en.md#how-159)** | Add questions and fields, preview the form and open or pause submissions. | — |
| **[Form templates](handbook/15.en.md#how-159)** | Start with workshop, volunteer, briefing or service forms. | — |
| **[Field types](handbook/15.en.md#how-159)** | Collect text, email, phone, dates, numbers, choices, uploads, confirmations and consent. | — |
| **[Conditional fields](handbook/15.en.md#how-159)** | Configure sections, required inputs, follow-up questions and numeric bounds. | — |
| **[Email verification](handbook/15.en.md#how-163)** | Accept a submission after the confirmation link is opened. Requires an email field and outgoing mail. | `SMTP_HOST` |
| **[Spam protection](handbook/15.en.md#how-163)** | Optionally require the browser to complete a local computational challenge. | — |
| **[Field mapping](handbook/15.en.md#how-159)** | Map answers to due dates, priority, labels or custom task fields. | — |
| **[Response export](handbook/15.en.md#how-159)** | Download form responses as an Excel file. | — |
| **[Public submissions](handbook/15.en.md#how-159)** | Submit on mobile without project access and receive a receipt number. Repeated submissions are detected. | — |
| **[Status lookup](handbook/15.en.md#how-157)** | Check the shared progress of a request on the public status page. | — |
| **[Registration from intake](handbook/15.en.md#how-157)** | Turn form submissions into contacts and event registrations. | — |
| **[Outgoing mail](handbook/15.en.md#how-170)** | Set up SMTP for invitations, login links, notifications and replies. A host is required to send mail. | `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` |
| **[Mail administration](handbook/15.en.md#how-170)** | Set up and test SMTP and IMAP in administration. Saved settings override the corresponding environment values. | — |
| **[Project mailbox](handbook/15.en.md#how-172)** | Set both the IMAP host and intake address. A mailbox supporting plus addressing routes messages into projects. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` `IMAP_PORT` `IMAP_SECURE` `IMAP_USER` `IMAP_PASSWORD` `IMAP_MAILBOX` `IMAP_POLL_SECONDS` |
| **[Mailbox polling](handbook/15.en.md#how-172)** | Poll a configured mailbox manually or set the polling interval. | `IMAP_POLL_SECONDS` |
| **[Mail threads](handbook/15.en.md#how-172)** | Reply from a case and collect follow-up messages in the same conversation. Requires incoming and outgoing mail. | `SMTP_HOST` `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **[Quarantine](handbook/15.en.md#how-172)** | Review or discard unmatched messages and limit retention. | `WERFT_QUARANTINE_DAYS` |

<a id="section-9"></a>

## Events and contacts

<details><summary>Screenshot · Project site</summary>

![Project site](images/en-events.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Contacts](handbook/16.en.md#how-176)** | Record people without accounts, including photos, roles, organizations and contact details. Spot duplicate addresses. | — |
| **[Participants](handbook/16.en.md#how-176)** | Link contacts to tasks and events and review their involvement. | — |
| **[Open roles](handbook/16.en.md#how-176)** | Assign vacant roles and describe contributions to tasks, events or shifts without granting access. | — |
| **[Contact visibility](handbook/16.en.md#how-176)** | Limit visibility of personal details and registrations in a project. | — |
| **[Project site](handbook/16.en.md#how-180)** | Store a location and reuse it for events. | — |
| **[Events](handbook/16.en.md#how-180)** | Schedule or cancel events with times, locations and agenda items. | — |
| **[Online and hybrid](handbook/16.en.md#how-180)** | Combine a meeting link with a physical venue and join directly. | — |
| **[Run sheets](handbook/16.en.md#how-180)** | Import agenda items and create minute-by-minute schedules with instructions. | — |
| **[Guest list](handbook/16.en.md#how-184)** | Manage registrations and assign groups and meal choices. | — |
| **[Seating](handbook/16.en.md#how-184)** | Assign registered guests to seats and check occupancy. | — |
| **[Table occupancy](handbook/16.en.md#how-184)** | Identify unseated guests and overbooked tables across the guest list and seating plan. | — |
| **[Floor and site plans](handbook/16.en.md#how-184)** | Arrange tables, rows, booths or equipment on a canvas with an optional background. | — |
| **[Layout presets](handbook/16.en.md#how-184)** | Start from round tables, theater rows, banquet seating or exhibition booths. | — |
| **[Plan variants](handbook/16.en.md#how-184)** | Copy plans, use them in templates, share and export to PDF. | — |
| **[Shifts](handbook/17.en.md#how-190)** | Assign weekly shifts with location, instructions and equipment. | — |
| **[Shift responses](handbook/17.en.md#how-190)** | Accept or decline shifts and track unfilled assignments. | — |
| **[Equipment and rentals](handbook/17.en.md#how-192)** | Track quantities, suppliers, dispatch and returns by event and exchange lists as CSV or Excel. | — |
| **[Return checks](handbook/17.en.md#how-192)** | Count dispatched and returned units and spot missing or damaged items. | — |
| **[Suppliers](handbook/17.en.md#how-192)** | Maintain a workspace directory of vendors, contacts, logos, terms and contract dates. | — |
| **[Resources](handbook/17.en.md#how-195)** | Manage project or shared rooms, vehicles and equipment with quantities and buffers. | — |
| **[Bookings](handbook/17.en.md#how-195)** | Check availability and conflicts and release bookings when events are cancelled. | — |

<a id="section-10"></a>

## Reporting, time and costs

<details><summary>Screenshot · Budget lines</summary>

![Budget lines](images/en-budget.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Goals](handbook/18.en.md#how-197)** | Record measures, units, baselines, targets, deadlines and owners. | — |
| **[Progress](handbook/18.en.md#how-197)** | Record dated measurements and explain goal status. | — |
| **[Risks](handbook/18.en.md#how-197)** | Assess causes, possible events and impacts and track mitigation. | — |
| **[Status report](handbook/08.en.md#how-200)** | Combine tasks, milestones, decisions, risks, budget and upcoming events for print or PDF. | — |
| **[Baseline](handbook/08.en.md#how-200)** | Capture dates and compare later changes, additions and removals. | — |
| **[Budget lines](handbook/17.en.md#how-202)** | Organize planned amounts by category and link tasks. | — |
| **[Amount basis](handbook/17.en.md#how-202)** | Choose net or gross amounts for project budgeting. | — |
| **[Commitments](handbook/17.en.md#how-202)** | Include open commitments when checking remaining funds. | — |
| **[Expenses](handbook/17.en.md#how-202)** | Record actual costs with supporting files and review variances. | — |
| **[Task costs](handbook/17.en.md#how-202)** | Allocate costs and effort to budget items and record time costs as expenses. | — |
| **[Hourly rates](handbook/18.en.md#how-207)** | Set rates to convert approved time to costs. | — |
| **[Timer](handbook/18.en.md#how-207)** | Track time on a task and save a draft when the timer stops. | — |
| **[Time entries](handbook/18.en.md#how-207)** | Record duration, activity and notes manually and submit drafts together. | — |
| **[Hour allowance](handbook/18.en.md#how-207)** | Track monthly allowances, usage and warnings. | — |
| **[Billing details](handbook/18.en.md#how-207)** | Record the client, cost center and billable status of time. | — |
| **[Timesheets](handbook/18.en.md#how-207)** | Review entries, explain corrections and release reports. | — |
| **[Cross-project time](handbook/18.en.md#how-207)** | Review entries across projects and control who can see them. | — |
| **[Effort estimates](handbook/18.en.md#how-214)** | Divide hours among assignees or allocate the full effort to each. | — |
| **[Availability](handbook/18.en.md#how-214)** | Account for work patterns, absences and calendar availability. | — |
| **[Workload](handbook/18.en.md#how-214)** | Enable capacity planning in the workspace and compare capacity with planned work. | — |
| **[Working days](handbook/18.en.md#how-214)** | Use work calendars, public holidays and buffers in scheduling. | — |

<a id="section-11"></a>

## Automation and workflow templates

<details><summary>Screenshot · Custom rules</summary>

![Custom rules](images/en-rule.png)

</details>

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Routing](handbook/19.en.md#how-218)** | Assign requests by form, source or answer to an area or owner. | — |
| **[First response](handbook/19.en.md#how-218)** | Remind owners about untouched cases after a set number of working days. | — |
| **[Deadline monitoring](handbook/19.en.md#how-218)** | Remind reviewers of overdue approvals and decisions and escalate when needed. | — |
| **[Task bundles](handbook/19.en.md#how-221)** | Create a task and checklist at the press of a button. | — |
| **[Ready to start](handbook/19.en.md#how-221)** | Set status or labels and flag work once predecessors finish. | — |
| **[Draft review](handbook/19.en.md#how-221)** | Create a review task for a newly uploaded revision. | — |
| **[Change requests](handbook/19.en.md#how-221)** | Prepare linked follow-up work when reviewers request changes. | — |
| **[Handover](handbook/19.en.md#how-221)** | Check task details and create a handover note and next step. | — |
| **[Advance reminder](handbook/19.en.md#how-221)** | Remind people about outstanding preparation before a milestone. | — |
| **[Volunteer assignments](handbook/19.en.md#how-218)** | Create an assignment from a volunteer form. | — |
| **[Debrief](handbook/19.en.md#how-221)** | Create a review bundle with a deadline after a milestone. | — |
| **[Budget checks](handbook/19.en.md#how-218)** | Request review of commitments that exceed thresholds or plans. | — |
| **[Service follow-up](handbook/19.en.md#how-218)** | Prompt staff about an overdue external reply and save a draft note. | — |
| **[Custom rules](handbook/19.en.md#how-231)** | Combine triggers and list, area or label conditions with up to three actions. | — |
| **[Rule actions](handbook/19.en.md#how-231)** | Set owners, deadlines, labels or columns, notify people or create follow-up steps. | — |
| **[Rule preview](handbook/19.en.md#how-231)** | Inspect triggers, conditions and actions before activation. | — |
| **[Rule history](handbook/19.en.md#how-231)** | Pause rules, inspect runs and retry failures. | — |

<a id="section-12"></a>

## Access and external collaboration

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Project roles](handbook/01.en.md#how-235)** | Assign appropriate permissions to project leads, members and guests. | — |
| **[Access explanation](handbook/20.en.md#how-236)** | Check why a person can see an item and which restrictions apply. | — |
| **[Guest access](handbook/21.en.md#how-237)** | Invite named guests and limit them to selected tools or areas. | — |
| **[Named invitations](handbook/21.en.md#how-237)** | Invite individual guests and later modify or revoke their access. | — |
| **[Guest view](handbook/21.en.md#how-237)** | Present key materials, next steps and pending reviews at entry. | — |
| **[Project links](handbook/21.en.md#how-237)** | Grant view, comment or edit rights to a project or selected areas by link. | — |
| **[Item links](handbook/21.en.md#how-241)** | Share individual pages, journals, plans and run sheets. | — |
| **[Sharing policy](handbook/21.en.md#how-241)** | Choose who can issue links or pause sharing for the project. | — |
| **[Guest co-editing](handbook/21.en.md#how-241)** | Let named visitors without accounts edit a page together through an edit link. | — |
| **[File sharing](handbook/21.en.md#how-241)** | Share specific files and folders externally and manage links. | — |
| **[Task sharing](handbook/21.en.md#how-241)** | Choose which properties and files a shared task exposes. | — |
| **[Share preview](handbook/21.en.md#how-241)** | Review visible people, comments, subtasks and properties before sharing. | — |
| **[Link protection](handbook/21.en.md#how-237)** | Set expiry and passwords for supported links or revoke access. | — |
| **[Guest branding](handbook/21.en.md#how-237)** | Customize the appearance of external pages. | — |
| **[Chat contacts](handbook/20.en.md#how-236)** | Decide which people guests and external participants can message. | — |
| **[External access](handbook/21.en.md#how-250)** | Review invitations, guests, shared links, calendar feeds and webhooks and revoke them individually. | — |
| **[Emergency lock](handbook/21.en.md#how-250)** | Preview and suspend external project access together with a logged reason. | — |
| **[Administrative emergency access](handbook/21.en.md#how-250)** | Identify projects without leads and record justified access. | — |
| **[Policies](handbook/20.en.md#how-236)** | Control guests, public links, API access, AI and external storage by workspace. | — |

<a id="section-13"></a>

## Integrations and interfaces

| Feature | What it does | Environment |
| --- | --- | --- |
| **[API access](handbook/25.en.md#how-254)** | Issue and revoke personal tokens with read or write access. | — |
| **[MCP](handbook/25.en.md#how-254)** | Connect agents through `/mcp` with an API token that limits read and write access. | — |
| **[MCP read tools](handbook/25.en.md#how-254)** | List and inspect projects and tasks, search content and read My Day. | — |
| **[MCP write tools](handbook/25.en.md#how-254)** | With write permission, create or update tasks, add comments and append checklist items. | — |
| **[Webhooks](handbook/25.en.md#how-258)** | Deliver events to HTTPS endpoints and verify signatures. Keep private targets disabled in production. | `WERFT_WEBHOOK_ALLOW_PRIVATE` |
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
| **[Providers and models](handbook/25.en.md#how-266)** | Configure an OpenAI-compatible provider, Azure OpenAI or the Claude API in administration and select models. Check the workspace policy. | — |
| **[Model routing](handbook/25.en.md#how-266)** | Select models for assistance, reading, writing, planning and background work. | — |
| **[Assistant permissions](handbook/25.en.md#how-266)** | Limit access to chat, mentions and journal tools to selected people. | — |
| **[Assistant chat](handbook/25.en.md#how-266)** | Ask questions directly or mention the assistant in supported conversations. | — |
| **[Writing help](handbook/25.en.md#how-270)** | Revise selected text and suggest alternative wording. | — |
| **[Summaries](handbook/25.en.md#how-270)** | Summarize tasks, notes and project progress. | — |
| **[Task suggestions](handbook/25.en.md#how-270)** | Suggest next steps or extract tasks from text and review them before applying. | — |
| **[File analysis](handbook/25.en.md#how-270)** | Use supported files as context for answers and analysis. | — |
| **[PDF text extraction](handbook/25.en.md#how-270)** | Extract embedded text from PDFs. A custom executable path needs a server override. | `WERFT_PDFTOTEXT_BIN` |
| **[Project planning](handbook/25.en.md#how-275)** | Draft a plan from a description and supporting material. | — |
| **[Agenda drafting](handbook/25.en.md#how-275)** | Prepare a meeting agenda from project context. | — |
| **[Minutes](handbook/25.en.md#how-275)** | Turn meeting content into draft minutes. | — |
| **[Report drafting](handbook/25.en.md#how-275)** | Combine project facts into a draft status report. | — |
| **[AI status assessment](handbook/25.en.md#how-275)** | Draft a status assessment from deadlines, milestones and pending decisions. | — |
| **[AI journal](handbook/25.en.md#how-275)** | Turn project activity into journal notes and recurring summaries. | — |
| **[Form drafting](handbook/25.en.md#how-281)** | Suggest questions and structure for a new form. | — |
| **[Form analysis](handbook/25.en.md#how-281)** | Summarize and analyze responses. | — |
| **[Intake triage](handbook/25.en.md#how-281)** | Classify incoming requests for follow-up. | — |
| **[Reply drafting](handbook/25.en.md#how-281)** | Draft a reply using selected context and review it before sending. | — |

<a id="section-15"></a>

## Administration and privacy

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Account management](handbook/23.en.md#how-2)** | Manage profiles, memberships, email changes, password messages and active sessions. | — |
| **[Delegation](handbook/23.en.md#how-2)** | Delegate individual duties such as managing users or viewing the audit log. | — |
| **[OpenID Connect](handbook/26.en.md#how-287)** | Set up multiple identity providers with individual sign-in labels. | — |
| **[SAML](handbook/26.en.md#how-287)** | Configure organization sign-in with an identity provider and signing certificate. | — |
| **[SCIM](handbook/26.en.md#how-287)** | Issue workspace credentials for automated provisioning and deactivation. | — |
| **[Personal data export](handbook/23.en.md#how-290)** | Export your own data or prepare an administrative export. | — |
| **[Account deletion](handbook/23.en.md#how-290)** | Review consequences and remove an account personally or as an administrator. | — |
| **[Branding](handbook/23.en.md#how-2)** | Customize branding, images and available templates. | — |
| **[Industry settings](handbook/23.en.md#how-2)** | Choose which industries appear in the template catalog. | — |
| **[Case retention](handbook/15.en.md#how-172)** | Set retention periods for requests and clear expired records. | — |
| **[Audit log](handbook/23.en.md#how-290)** | Review, filter and export activity. The default retention period is 365 days. | `WERFT_AUDIT_DAYS` |
| **[Delivery log](handbook/23.en.md#how-290)** | Inspect deliveries and failures and configure retention and subject logging. The default stack does not pass these two overrides. | `WERFT_DELIVERY_DAYS` `WERFT_DELIVERY_SUBJECTS` |
| **[Security alerts](handbook/23.en.md#how-290)** | Set alerts and recipients in administration. Requires outgoing mail. The default stack does not pass these two overrides. | `WERFT_SECURITY_ALERTS` `WERFT_SECURITY_ALERT_TO` |

<a id="section-16"></a>

## Installation and operations

| Feature | What it does | Environment |
| --- | --- | --- |
| **[Required settings](handbook/26.en.md#how-1)** | Compose requires the browser-facing URL, a persistent app secret and the database password. | `WERFT_URL` `WERFT_SECRET` `DB_PASSWORD` |
| **[Docker and Portainer](handbook/26.en.md#how-1)** | Use the pinned Compose version or set the image to ghcr.io/struexio/werft:latest for the newest stable release. | `WERFT_IMAGE` |
| **[Ports](handbook/26.en.md#how-1)** | Change the host port, for example to 9080. The container uses 3000. Include the browser-facing port in the URL. | `WERFT_PORT` `WERFT_URL` |
| **[Reverse proxy](handbook/26.en.md#how-1)** | Configure trusted proxies, client IP headers and additional trusted origins as needed. | `WERFT_TRUSTED_PROXIES` `WERFT_CLIENT_IP_HEADER` `WERFT_TRUSTED_ORIGINS` |
| **[Database](handbook/26.en.md#how-302)** | Configure the PostgreSQL database, user and per-process connection pool. | `DB_DATABASE` `DB_USERNAME` `WERFT_DB_POOL` |
| **[External database](handbook/26.en.md#how-302)** | With custom server configuration use a connection URL or individual fields and optionally TLS with a CA file. The default stack uses internal PostgreSQL. | `DATABASE_URL` `DB_HOST` `DB_PORT` `DB_SSLMODE` `DB_SSL_CA` |
| **[Backups](handbook/26.en.md#how-304)** | Back up the database and local files on startup and daily. Set time, time zone and local retention. | `BACKUP_TIME` `TZ` `BACKUP_KEEP_DAYS` |
| **[Backup status](handbook/26.en.md#how-304)** | Monitor a separately mounted status file from a custom backup job. The included service does not create it. | `WERFT_BACKUP_STATUS_FILE` |
| **[Operations dashboard](handbook/26.en.md#how-306)** | Check service health, storage, limits and mailbox polling. | — |
| **[Upload limits](handbook/26.en.md#how-306)** | Review effective limits for attachments, forms, images, imports and mail. | — |
| **[Retention preview](handbook/26.en.md#how-306)** | Review the effects of shorter retention periods before changing them. | — |
| **[Prometheus](handbook/26.en.md#how-306)** | Configure /metrics access in administration or set a fixed bearer token. | `WERFT_METRICS_TOKEN` |
| **[Readiness](handbook/26.en.md#how-306)** | Check readiness and version at /api/health/ready. Allow traffic to drain on shutdown. | `WERFT_SHUTDOWN_DRAIN_SECONDS` |
| **[Native server](handbook/26.en.md#how-302)** | Set data and public directories, displayed version and runtime mode. The official image sets these values. | `WERFT_DATA_DIR` `WERFT_PUBLIC_DIR` `WERFT_VERSION` `NODE_ENV` |
