/**
 * Audit 0.36 F10: “Share” clarifies the intention first. If you want to bring someone into the project or
 * invite them as a guest, you end up in “persons” – from anywhere, even from a task (event that opens
 * `ProjectPage`).
 */
export interface PeopleRequest {
  projectId: string;
  /** Section in “People” to be in front */
  focus: 'members' | 'guests';
  /** Invite guest for exactly this task (pre-selection of the release) */
  guestTask?: { id: string; title: string };
}
export const PEOPLE_EVENT = 'werft:people';
export const openPeople = (r: PeopleRequest) => window.dispatchEvent(new CustomEvent<PeopleRequest>(PEOPLE_EVENT, { detail: r }));
