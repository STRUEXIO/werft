# Werft feature guide

[Deutsch](features.de.md) · [Operations guide](operations.md) · [Environment template](../.env.example) · [Docker Compose](../docker-compose.yml)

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

| Feature | What it does | Environment |
| --- | --- | --- |
| **Initial setup** | Create the first account and workspace. Find the generated key in the private app log unless you set one. | `WERFT_SETUP_KEY` `WERFT_ADMIN_EMAIL` |
| **Instance name** | Name the installation for members. | `WERFT_INSTANCE_NAME` |
| **Language** | Choose German or English. The server default covers email and users without a preference. | `WERFT_LANGUAGE` |
| **Sign-in** | Use email and password, accept invitations or recover account access. | — |
| **Sign-in link** | Request an email link to sign in without a password. Requires outgoing mail. | `SMTP_HOST` |
| **Reauthentication** | Confirm sensitive account changes with a password or fresh sign-in link. | — |
| **Passkeys** | Register and remove device credentials for sign-in. | — |
| **Company sign-in** | Connect an account to a configured identity provider. | — |
| **Profile** | Edit display name, profile photo and account details. | — |
| **Appearance** | Adjust display preferences and the task detail layout. | — |
| **Install as an app** | Launch Werft from a home screen or desktop and work on mobile. | — |
| **Lobby** | Organize project cards into folders. | — |
| **Lobby widgets** | Choose content, layout and backgrounds for personal dashboards. | — |
| **Personal cards** | Use notes, a clock and the configured assistant as widgets. | — |
| **Portfolio status** | Surface news, waiting requests, tasks and events across projects. | — |
| **Quick entry and drop zone** | Capture work and drop materials from the lobby. | — |
| **Portfolio timeline** | Compare project schedules on one timeline. | — |
| **Switcher** | Jump between projects and return to recent work. | — |
| **Command palette** | Find and run commands or navigate using the keyboard. | — |
| **Keyboard shortcuts** | Open the shortcut reference and perform frequent actions without a mouse. | — |
| **Offline status** | See the last loaded state and synchronize queued changes when connectivity returns. | — |
| **Save status** | Spot pending saves and conflicting edits. | — |
| **Search** | Filter content and activity and open results in context. | — |
| **Hints and help** | See suggested next steps, mute hints or open help. | — |

<a id="section-2"></a>

## Workspaces and projects

| Feature | What it does | Environment |
| --- | --- | --- |
| **Workspaces** | Create, configure and retire separate collections of projects. | — |
| **Workspace lifecycle** | Manage workspaces and review affected content before deletion. | — |
| **Teams** | Group members and manage access through teams. | — |
| **Team import** | Use a team to add multiple project members. | — |
| **Team archive** | Archive inactive teams and find them in administration. | — |
| **Invitations** | Copy or email invitation links and manage pending members. | — |
| **New projects** | Start from scratch or a plan and choose dates and appearance. | — |
| **Project statistics** | Compare progress, open work and overdue items through project metrics. | — |
| **Purpose and phase** | Show a purpose statement and distinguish planned, active and completed projects. | — |
| **Data notice** | Display guidance on data that should stay out of a project. | — |
| **Template catalog** | Preview plans by industry or use case. | — |
| **Project plan** | Customize building blocks, roles and date anchors in a template. | — |
| **Custom templates** | Save reusable building blocks and project templates. | — |
| **Template checks** | Review potentially sensitive template content before sharing. | — |
| **Template versions** | Publish a workspace template and keep subsequent edits as a draft. | — |
| **Duplication** | Use an existing project as a starting point. | — |
| **Project transfer** | Move a project to another workspace. | — |
| **Project design** | Choose a cover, colors, symbols and project header. | — |
| **Project tools** | Enable relevant modules and organize the toolbar. | — |
| **Overview** | Arrange metrics, pins, pending feedback and tool widgets. | — |
| **Project status** | Describe progress and concerns with a short explanation. | — |
| **Signals** | Spot blocked work and pending decisions. | — |
| **Areas** | Organize content in ordered areas and subareas. | — |
| **Area coordination** | Delegate responsibility for a specific area's team and subareas. | — |
| **Visibility** | Restrict team access and keep personal content in a private area. | — |
| **Moving content** | Move tasks, files, pages, topics, contacts and requests and review access changes. | — |
| **Archive** | Remove finished projects from active views and reopen them. | — |
| **Trash** | Review deleted projects and content, restore them or remove them permanently. | — |

<a id="section-3"></a>

## Tasks and views

| Feature | What it does | Environment |
| --- | --- | --- |
| **Quick capture** | Enter tasks inline, paste text or turn files into tasks. | — |
| **Lists and sections** | Group, sort and drag tasks into order. | — |
| **List design** | Choose list colors, symbols and visible information. | — |
| **Assignment** | Record owners, participants and contacts without a Werft account. | — |
| **Labels and priority** | Categorize work and rank urgency. | — |
| **Task keys** | Find tasks by project prefix and number and copy direct links. | — |
| **Custom fields** | Capture structured data and display it in views. | — |
| **Description** | Collaborate on formatted text, links and embedded material. | — |
| **Code blocks** | Format code and copy a whole block. | — |
| **Task design** | Distinguish tasks with images, symbols and colors. | — |
| **Detail view** | Open tasks in a docked panel or full screen and navigate their details. | — |
| **Checklists** | Tick off steps and track outstanding items. | — |
| **Subtasks** | Break larger tasks into separately managed pieces. | — |
| **Scheduling** | Set start dates, deadlines, durations and milestones. | — |
| **Event-relative dates** | Move due dates with an event or detach them. | — |
| **Recurrence** | Set rules for recurring tasks and their next dates. | — |
| **Dependencies** | Link predecessors and successors and identify blocked tasks. | — |
| **Related items** | Connect related tasks and project content. | — |
| **Quotes** | Keep statements with their context and source in a task. | — |
| **Workflow rules** | Define list-specific states and prerequisites for column changes. | — |
| **Completion** | Complete or reopen work and choose or defer the next step. | — |
| **Bulk actions** | Update or move multiple tasks together. | — |
| **File drop** | Drop one or more files to create work from attachments. | — |
| **Task transfer** | Transfer tasks to a different project. | — |
| **Undo** | Reverse supported editing actions. | — |
| **Comments** | Keep questions, replies and mentions with the task. | — |
| **Comment to task** | Turn feedback into a linked task. | — |
| **History** | Review changes and progress in the task log. | — |
| **Activity feed** | Load earlier project activity and return to the associated item. | — |
| **Following** | Subscribe to updates on selected tasks. | — |
| **List** | Edit open and completed work inline. | — |
| **Board** | Move cards between columns to track status. | — |
| **Work in progress** | Set limits for cards per column and spot excess work on the board or during import. | — |
| **Table** | Compare and edit fields in columns. | — |
| **Calendar** | Review tasks by date and schedule work. | — |
| **Timeline** | Plan date ranges, milestones and dependencies visually. | — |
| **Saved views** | Reuse filters and sort orders. | — |
| **Import** | Map CSV, Excel, Planner exports and pasted tables before importing. | — |
| **Export** | Download supported views as Excel or CSV or print them to PDF. | — |

<a id="section-4"></a>

## My Day, calendars and notifications

| Feature | What it does | Environment |
| --- | --- | --- |
| **My Day** | Gather and edit tasks across projects. | — |
| **Daily layout** | Show focus, agenda, waiting and completed blocks and filter them by project. | — |
| **Daily planning** | Schedule tasks in time blocks and allow buffers around events. | — |
| **OAuth callback** | Register the public Werft origin followed by `/api/me/planning/oauth/callback` with Google and Microsoft. | `WERFT_URL` |
| **Calendar sources** | Overlay calendars and decide which sources reserve time. | — |
| **Calendar encryption** | Protect connection details. The key defaults to one derived from WERFT_SECRET. Preserve existing settings. | `WERFT_PLAN_KEY` |
| **Google Calendar** | Connect in daily planning using per-connection OAuth credentials or instance defaults. | `WERFT_PLAN_GOOGLE_CLIENT_ID` `WERFT_PLAN_GOOGLE_CLIENT_SECRET` |
| **Microsoft and Outlook** | Connect a personal calendar using individual or shared OAuth settings. | `WERFT_PLAN_MICROSOFT_CLIENT_ID` `WERFT_PLAN_MICROSOFT_CLIENT_SECRET` |
| **ICS and CalDAV input** | Connect external calendar URLs. Only allow additional trusted internal HTTPS hosts when necessary. | `WERFT_PLAN_ALLOW_HOSTS` |
| **Project subscription** | Generate a personal read-only ICS feed for visible deadlines, events and milestones. | — |
| **CalDAV tasks** | Create app credentials, select project lists and My Day, limit write access and revoke credentials. | — |
| **Device profile** | Download a CalDAV setup profile for Apple devices. | — |
| **Inbox** | Review notifications and jump to their source. | — |
| **Email replies** | Reply to notifications by email. Configure plus addressing and incoming mail. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **Reminders** | Set reminders and postpone prompts. | — |
| **Notification rules** | Choose personal channels and instance defaults by event. | — |
| **Push** | Receive alerts on supported devices after granting browser permission. Requires HTTPS and outbound connectivity. | — |
| **Immediate email and digests** | Select individual messages or summaries. Requires outgoing mail below. | `SMTP_HOST` |
| **Digest frequency** | Receive a summary daily or weekly on Monday. | `SMTP_HOST` |

<a id="section-5"></a>

## Files and media

| Feature | What it does | Environment |
| --- | --- | --- |
| **File library** | Upload files, organize folders and browse a grid or list. | `WERFT_MAX_UPLOAD_MB` |
| **Organization** | Select, sort, move, tag and batch-edit files. | — |
| **Saved file views** | Save personal or shared file views. | — |
| **Text and Markdown** | Create and edit text files and preview Markdown. | — |
| **Web links** | Save web pages as linked project material. | — |
| **Link history** | Save a changed URL as a new revision and review previous targets. | — |
| **Link lookup** | Allow title lookup and availability checks in administration. | — |
| **File versions** | Upload revisions and keep feedback attached to the relevant version. | — |
| **File comments** | Attach comments to a revision and follow replies. | — |
| **Media preview** | Review images, PDFs, audio and video in the file viewer. | — |
| **Annotations** | Mark and discuss positions in plans and media and track them as tasks with previews. | — |
| **Office preview** | Convert Office files for viewing and limit size, page count and conversion time. | `WERFT_OFFICE_PREVIEW` `WERFT_OFFICE_BIN` `WERFT_PREVIEW_MAX_MB` `WERFT_PREVIEW_MAX_PAGES` `WERFT_PREVIEW_TIMEOUT_S` |
| **On-site inspections** | Rate checklist items, add photos and notes and collect signatures on the device. | — |
| **Final inspection record** | Finalize a record and store its PDF in the selected folder. It can no longer be edited. | — |
| **Defect tracking** | Turn defects and their photos into individual tasks. | — |
| **Local storage** | Keep uploads on the persistent app volume and recover deleted attachments during the retention period. | `WERFT_TRASH_DAYS` |
| **S3 storage** | Use an existing bucket for uploads. Configure bucket and credentials and check endpoint and region with the provider. | `WERFT_S3_BUCKET` `WERFT_S3_ACCESS_KEY` `WERFT_S3_SECRET_KEY` `WERFT_S3_ENDPOINT` `WERFT_S3_REGION` `WERFT_S3_PREFIX` `WERFT_S3_PATH_STYLE` |
| **Storage administration** | Choose a local volume or S3 in administration. A bucket configured through the environment fixes the storage backend. | `WERFT_S3_BUCKET` |
| **External drives** | Enable OneDrive, SharePoint, OpenCloud, Nextcloud or WebDAV for selected workspaces in administration. | — |
| **Link or copy files** | Connect a personal drive and select files under the provider policy. | — |

<a id="section-6"></a>

## Notes, wiki and journal

| Feature | What it does | Environment |
| --- | --- | --- |
| **Page tree** | Create, reorder and move pages and subpages. | — |
| **Metadata** | Organize notes with dates, tags, templates and filters. | — |
| **Collaborative editor** | Write together, format text and build an outline from headings. | — |
| **Highlights** | Add callouts, text colors and highlights. | — |
| **Embeds** | Insert media, project material and links to other pages. | — |
| **Meeting notes** | Keep reference material beside the page while taking minutes. | — |
| **Page comments** | Discuss feedback in the context of a page. | — |
| **Versions** | Inspect revisions and recover earlier content. | — |
| **Wiki maintenance** | Review links and page structure. | — |
| **Wiki home** | Choose a home page and search the page tree. | — |
| **Page reviews** | Assign an owner to review a page. | — |
| **Backlinks** | Find incoming page links and link directly to sections. | — |
| **Wiki transfer** | Export page packages and preview ZIP, Markdown, text, HTML or DOCX imports. | — |
| **Project journal** | Record feedback and events chronologically with links to project content. | — |
| **Journal sharing** | Comment on entries, export a running log and share by link. | — |

<a id="section-7"></a>

## Communication, approvals and decisions

| Feature | What it does | Environment |
| --- | --- | --- |
| **Topics** | Organize discussions by subject and convert outcomes into work. | — |
| **Project chat** | Exchange messages and mention project participants. | — |
| **Direct and group messages** | Hold private and group conversations outside project topics. | — |
| **Presence** | See status, read receipts and typing activity. | — |
| **Message capture** | Turn chat messages into trackable work. | — |
| **Review requests** | Send tasks, notes or specific file versions for review with a message and optional deadline. | — |
| **Multi-stage approval** | Require one or all reviewers at each stage. Content changes stop the active procedure. | — |
| **Approval register** | Track outstanding and completed reviews, outcomes and versions. | — |
| **Decisions** | Request a decision and record the outcome. | — |
| **Polls** | Collect options and votes, close polls and reopen them. | — |
| **Date polls** | Compare meeting options internally or through a public voting link. | — |

<a id="section-8"></a>

## Requests, forms and mail

| Feature | What it does | Environment |
| --- | --- | --- |
| **Cases** | Triage requests, assign owners, change status or reject spam. | — |
| **Case to task** | Create work linked to the original request and find existing follow-up tasks. | — |
| **Form builder** | Add questions and fields, preview the form and open or pause submissions. | — |
| **Form templates** | Start with workshop, volunteer, briefing or service forms. | — |
| **Field types** | Collect text, email, phone, dates, numbers, choices, uploads, confirmations and consent. | — |
| **Conditional fields** | Configure sections, required inputs, follow-up questions and numeric bounds. | — |
| **Email verification** | Accept a submission after the confirmation link is opened. Requires an email field and outgoing mail. | `SMTP_HOST` |
| **Spam protection** | Optionally require the browser to complete a local computational challenge. | — |
| **Field mapping** | Map answers to due dates, priority, labels or custom task fields. | — |
| **Response export** | Download form responses as an Excel file. | — |
| **Public submissions** | Submit on mobile without project access and receive a receipt number. Repeated submissions are detected. | — |
| **Status lookup** | Check the shared progress of a request on the public status page. | — |
| **Registration from intake** | Turn form submissions into contacts and event registrations. | — |
| **Outgoing mail** | Set up SMTP for invitations, login links, notifications and replies. A host is required to send mail. | `SMTP_HOST` `SMTP_PORT` `SMTP_SECURE` `SMTP_USER` `SMTP_PASSWORD` `SMTP_FROM` |
| **Mail administration** | Set up and test SMTP and IMAP in administration. Saved settings override the corresponding environment values. | — |
| **Project mailbox** | Set both the IMAP host and intake address. A mailbox supporting plus addressing routes messages into projects. | `IMAP_HOST` `WERFT_INTAKE_ADDRESS` `IMAP_PORT` `IMAP_SECURE` `IMAP_USER` `IMAP_PASSWORD` `IMAP_MAILBOX` `IMAP_POLL_SECONDS` |
| **Mailbox polling** | Poll a configured mailbox manually or set the polling interval. | `IMAP_POLL_SECONDS` |
| **Mail threads** | Reply from a case and collect follow-up messages in the same conversation. Requires incoming and outgoing mail. | `SMTP_HOST` `IMAP_HOST` `WERFT_INTAKE_ADDRESS` |
| **Quarantine** | Review or discard unmatched messages and limit retention. | `WERFT_QUARANTINE_DAYS` |

<a id="section-9"></a>

## Events and contacts

| Feature | What it does | Environment |
| --- | --- | --- |
| **Contacts** | Record people without accounts, including photos, roles, organizations and contact details. Spot duplicate addresses. | — |
| **Participants** | Link contacts to tasks and events and review their involvement. | — |
| **Open roles** | Assign vacant roles and describe contributions to tasks, events or shifts without granting access. | — |
| **Contact visibility** | Limit visibility of personal details and registrations in a project. | — |
| **Project site** | Store a location and reuse it for events. | — |
| **Events** | Schedule or cancel events with times, locations and agenda items. | — |
| **Online and hybrid** | Combine a meeting link with a physical venue and join directly. | — |
| **Run sheets** | Import agenda items and create minute-by-minute schedules with instructions. | — |
| **Guest list** | Manage registrations and assign groups and meal choices. | — |
| **Seating** | Assign registered guests to seats and check occupancy. | — |
| **Table occupancy** | Identify unseated guests and overbooked tables across the guest list and seating plan. | — |
| **Floor and site plans** | Arrange tables, rows, booths or equipment on a canvas with an optional background. | — |
| **Layout presets** | Start from round tables, theater rows, banquet seating or exhibition booths. | — |
| **Plan variants** | Copy plans, use them in templates, share and export to PDF. | — |
| **Shifts** | Assign weekly shifts with location, instructions and equipment. | — |
| **Shift responses** | Accept or decline shifts and track unfilled assignments. | — |
| **Equipment and rentals** | Track quantities, suppliers, dispatch and returns by event and exchange lists as CSV or Excel. | — |
| **Return checks** | Count dispatched and returned units and spot missing or damaged items. | — |
| **Suppliers** | Maintain a workspace directory of vendors, contacts, logos, terms and contract dates. | — |
| **Resources** | Manage project or shared rooms, vehicles and equipment with quantities and buffers. | — |
| **Bookings** | Check availability and conflicts and release bookings when events are cancelled. | — |

<a id="section-10"></a>

## Reporting, time and costs

| Feature | What it does | Environment |
| --- | --- | --- |
| **Goals** | Record measures, units, baselines, targets, deadlines and owners. | — |
| **Progress** | Record dated measurements and explain goal status. | — |
| **Risks** | Assess causes, possible events and impacts and track mitigation. | — |
| **Status report** | Combine tasks, milestones, decisions, risks, budget and upcoming events for print or PDF. | — |
| **Baseline** | Capture dates and compare later changes, additions and removals. | — |
| **Budget lines** | Organize planned amounts by category and link tasks. | — |
| **Amount basis** | Choose net or gross amounts for project budgeting. | — |
| **Commitments** | Include open commitments when checking remaining funds. | — |
| **Expenses** | Record actual costs with supporting files and review variances. | — |
| **Task costs** | Allocate costs and effort to budget items and record time costs as expenses. | — |
| **Hourly rates** | Set rates to convert approved time to costs. | — |
| **Timer** | Track time on a task and save a draft when the timer stops. | — |
| **Time entries** | Record duration, activity and notes manually and submit drafts together. | — |
| **Hour allowance** | Track monthly allowances, usage and warnings. | — |
| **Billing details** | Record the client, cost center and billable status of time. | — |
| **Timesheets** | Review entries, explain corrections and release reports. | — |
| **Cross-project time** | Review entries across projects and control who can see them. | — |
| **Effort estimates** | Divide hours among assignees or allocate the full effort to each. | — |
| **Availability** | Account for work patterns, absences and calendar availability. | — |
| **Workload** | Enable capacity planning in the workspace and compare capacity with planned work. | — |
| **Working days** | Use work calendars, public holidays and buffers in scheduling. | — |

<a id="section-11"></a>

## Automation and workflow templates

| Feature | What it does | Environment |
| --- | --- | --- |
| **Routing** | Assign requests by form, source or answer to an area or owner. | — |
| **First response** | Remind owners about untouched cases after a set number of working days. | — |
| **Deadline monitoring** | Remind reviewers of overdue approvals and decisions and escalate when needed. | — |
| **Task bundles** | Create a task and checklist at the press of a button. | — |
| **Ready to start** | Set status or labels and flag work once predecessors finish. | — |
| **Draft review** | Create a review task for a newly uploaded revision. | — |
| **Change requests** | Prepare linked follow-up work when reviewers request changes. | — |
| **Handover** | Check task details and create a handover note and next step. | — |
| **Advance reminder** | Remind people about outstanding preparation before a milestone. | — |
| **Volunteer assignments** | Create an assignment from a volunteer form. | — |
| **Debrief** | Create a review bundle with a deadline after a milestone. | — |
| **Budget checks** | Request review of commitments that exceed thresholds or plans. | — |
| **Service follow-up** | Prompt staff about an overdue external reply and save a draft note. | — |
| **Custom rules** | Combine triggers and list, area or label conditions with up to three actions. | — |
| **Rule actions** | Set owners, deadlines, labels or columns, notify people or create follow-up steps. | — |
| **Rule preview** | Inspect triggers, conditions and actions before activation. | — |
| **Rule history** | Pause rules, inspect runs and retry failures. | — |

<a id="section-12"></a>

## Access and external collaboration

| Feature | What it does | Environment |
| --- | --- | --- |
| **Project roles** | Assign appropriate permissions to project leads, members and guests. | — |
| **Access explanation** | Check why a person can see an item and which restrictions apply. | — |
| **Guest access** | Invite named guests and limit them to selected tools or areas. | — |
| **Named invitations** | Invite individual guests and later modify or revoke their access. | — |
| **Guest view** | Present key materials, next steps and pending reviews at entry. | — |
| **Project links** | Grant view, comment or edit rights to a project or selected areas by link. | — |
| **Item links** | Share individual pages, journals, plans and run sheets. | — |
| **Sharing policy** | Choose who can issue links or pause sharing for the project. | — |
| **Guest co-editing** | Let named visitors without accounts edit a page together through an edit link. | — |
| **File sharing** | Share specific files and folders externally and manage links. | — |
| **Task sharing** | Choose which properties and files a shared task exposes. | — |
| **Share preview** | Review visible people, comments, subtasks and properties before sharing. | — |
| **Link protection** | Set expiry and passwords for supported links or revoke access. | — |
| **Guest branding** | Customize the appearance of external pages. | — |
| **Chat contacts** | Decide which people guests and external participants can message. | — |
| **External access** | Review invitations, guests, shared links, calendar feeds and webhooks and revoke them individually. | — |
| **Emergency lock** | Preview and suspend external project access together with a logged reason. | — |
| **Administrative emergency access** | Identify projects without leads and record justified access. | — |
| **Policies** | Control guests, public links, API access, AI and external storage by workspace. | — |

<a id="section-13"></a>

## Integrations and interfaces

| Feature | What it does | Environment |
| --- | --- | --- |
| **API access** | Issue and revoke personal tokens with read or write access. | — |
| **MCP** | Connect agents through `/mcp` with an API token that limits read and write access. | — |
| **MCP read tools** | List and inspect projects and tasks, search content and read My Day. | — |
| **MCP write tools** | With write permission, create or update tasks, add comments and append checklist items. | — |
| **Webhooks** | Deliver events to HTTPS endpoints and verify signatures. Keep private targets disabled in production. | `WERFT_WEBHOOK_ALLOW_PRIVATE` |
| **Microsoft Teams** | Post project events to a channel using its webhook URL in Werft. | — |
| **Google Chat** | Connect a Google Chat space using its webhook. | — |
| **Slack** | Send notifications to a channel using an incoming webhook. | — |
| **Workspace channel** | Set a common notification destination across projects. | — |
| **Jira** | Configure read access to Jira Cloud or Data Center in administration and link or import issues. | — |
| **KaBa import** | Preview imported work and check for unsupported elements. | — |
| **Service accounts** | Manage shared drive connections for projects and restrict access. | — |

<a id="section-14"></a>

## AI assistant and tools

| Feature | What it does | Environment |
| --- | --- | --- |
| **Providers and models** | Configure an OpenAI-compatible provider, Azure OpenAI or the Claude API in administration and select models. Check the workspace policy. | — |
| **Model routing** | Select models for assistance, reading, writing, planning and background work. | — |
| **Assistant permissions** | Limit access to chat, mentions and journal tools to selected people. | — |
| **Assistant chat** | Ask questions directly or mention the assistant in supported conversations. | — |
| **Writing help** | Revise selected text and suggest alternative wording. | — |
| **Summaries** | Summarize tasks, notes and project progress. | — |
| **Task suggestions** | Suggest next steps or extract tasks from text and review them before applying. | — |
| **File analysis** | Use supported files as context for answers and analysis. | — |
| **PDF text extraction** | Extract embedded text from PDFs. A custom executable path needs a server override. | `WERFT_PDFTOTEXT_BIN` |
| **Project planning** | Draft a plan from a description and supporting material. | — |
| **Agenda drafting** | Prepare a meeting agenda from project context. | — |
| **Minutes** | Turn meeting content into draft minutes. | — |
| **Report drafting** | Combine project facts into a draft status report. | — |
| **AI status assessment** | Draft a status assessment from deadlines, milestones and pending decisions. | — |
| **AI journal** | Turn project activity into journal notes and recurring summaries. | — |
| **Form drafting** | Suggest questions and structure for a new form. | — |
| **Form analysis** | Summarize and analyze responses. | — |
| **Intake triage** | Classify incoming requests for follow-up. | — |
| **Reply drafting** | Draft a reply using selected context and review it before sending. | — |

<a id="section-15"></a>

## Administration and privacy

| Feature | What it does | Environment |
| --- | --- | --- |
| **Account management** | Manage profiles, memberships, email changes, password messages and active sessions. | — |
| **Delegation** | Delegate individual duties such as managing users or viewing the audit log. | — |
| **OpenID Connect** | Set up multiple identity providers with individual sign-in labels. | — |
| **SAML** | Configure organization sign-in with an identity provider and signing certificate. | — |
| **SCIM** | Issue workspace credentials for automated provisioning and deactivation. | — |
| **Personal data export** | Export your own data or prepare an administrative export. | — |
| **Account deletion** | Review consequences and remove an account personally or as an administrator. | — |
| **Branding** | Customize branding, images and available templates. | — |
| **Industry settings** | Choose which industries appear in the template catalog. | — |
| **Case retention** | Set retention periods for requests and clear expired records. | — |
| **Audit log** | Review, filter and export activity. The default retention period is 365 days. | `WERFT_AUDIT_DAYS` |
| **Delivery log** | Inspect deliveries and failures and configure retention and subject logging. The default stack does not pass these two overrides. | `WERFT_DELIVERY_DAYS` `WERFT_DELIVERY_SUBJECTS` |
| **Security alerts** | Set alerts and recipients in administration. Requires outgoing mail. The default stack does not pass these two overrides. | `WERFT_SECURITY_ALERTS` `WERFT_SECURITY_ALERT_TO` |

<a id="section-16"></a>

## Installation and operations

| Feature | What it does | Environment |
| --- | --- | --- |
| **Required settings** | Compose requires the browser-facing URL, a persistent app secret and the database password. | `WERFT_URL` `WERFT_SECRET` `DB_PASSWORD` |
| **Docker and Portainer** | Use the pinned Compose version or set the image to ghcr.io/struexio/werft:latest for the newest stable release. | `WERFT_IMAGE` |
| **Ports** | Change the host port, for example to 9080. The container uses 3000. Include the browser-facing port in the URL. | `WERFT_PORT` `WERFT_URL` |
| **Reverse proxy** | Configure trusted proxies, client IP headers and additional trusted origins as needed. | `WERFT_TRUSTED_PROXIES` `WERFT_CLIENT_IP_HEADER` `WERFT_TRUSTED_ORIGINS` |
| **Database** | Configure the PostgreSQL database, user and per-process connection pool. | `DB_DATABASE` `DB_USERNAME` `WERFT_DB_POOL` |
| **External database** | With custom server configuration use a connection URL or individual fields and optionally TLS with a CA file. The default stack uses internal PostgreSQL. | `DATABASE_URL` `DB_HOST` `DB_PORT` `DB_SSLMODE` `DB_SSL_CA` |
| **Backups** | Back up the database and local files on startup and daily. Set time, time zone and local retention. | `BACKUP_TIME` `TZ` `BACKUP_KEEP_DAYS` |
| **Backup status** | Monitor a separately mounted status file from a custom backup job. The included service does not create it. | `WERFT_BACKUP_STATUS_FILE` |
| **Operations dashboard** | Check service health, storage, limits and mailbox polling. | — |
| **Upload limits** | Review effective limits for attachments, forms, images, imports and mail. | — |
| **Retention preview** | Review the effects of shorter retention periods before changing them. | — |
| **Prometheus** | Configure /metrics access in administration or set a fixed bearer token. | `WERFT_METRICS_TOKEN` |
| **Readiness** | Check readiness and version at /api/health/ready. Allow traffic to drain on shutdown. | `WERFT_SHUTDOWN_DRAIN_SECONDS` |
| **Native server** | Set data and public directories, displayed version and runtime mode. The official image sets these values. | `WERFT_DATA_DIR` `WERFT_PUBLIC_DIR` `WERFT_VERSION` `NODE_ENV` |
