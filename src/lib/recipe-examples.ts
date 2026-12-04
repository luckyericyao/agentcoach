type FindingStatus = "documented" | "hypothesis" | "unknown";

export const recipeFindingLabels = {
  documented: "Documented in sample",
  hypothesis: "Working hypothesis",
  unknown: "Open question",
} as const satisfies Record<FindingStatus, string>;

export const recipeExampleDisclosure = "Illustrative scenario. No real company, live run, or expert verification.";

export type RecipeWorkedExample = Readonly<{
  kind: "synthetic";
  title: string;
  scenario: string;
  sources: readonly { id: string; date: string; label: string; excerpt: string }[];
  output: {
    summary: string;
    findings: readonly { status: FindingStatus; text: string; sourceIds: readonly string[] }[];
    handoff: string;
  } & (
    | { agenda: readonly { minutes: number; topic: string }[]; gates?: never }
    | { gates: readonly { title: string; rule: string }[]; agenda?: never }
  );
  reviewChecklist: readonly string[];
}>;

export function recipeExampleHeadings(example: RecipeWorkedExample) {
  return example.output.agenda
    ? { objective: "Meeting objective", draft: "Draft meeting brief", steps: "Proposed agenda" }
    : { objective: "Workflow objective", draft: "Draft routing note", steps: "Decision gates" };
}

const biotechMeetingExample = {
  kind: "synthetic",
  title: "Partnering meeting brief",
  scenario: "Prepare a 20-minute introductory meeting between a pharma partnering team and a biotech business development team. Decide whether a second discussion is worth scheduling.",
  sources: [
    {
      id: "S1", date: "2026-10-08", label: "Partnering brief",
      excerpt: "For introductory meetings, bring a non-confidential capability summary. Name the evidence a second discussion would need.",
    },
    {
      id: "S2", date: "2026-10-12", label: "Internal capability note",
      excerpt: "The BD team has an approved non-confidential one-page summary. Detailed materials have not been cleared for sharing.",
    },
    {
      id: "S3", date: "2026-10-15", label: "Meeting intake note",
      excerpt: "A 20-minute introductory slot is penciled in. Attendees and next-step criteria are unconfirmed.",
    },
  ],
  output: {
    summary: "Use the introductory slot to test fit. Bring only the approved one-pager and agree what evidence would warrant a second discussion.",
    findings: [
      {
        status: "documented",
        text: "A non-confidential summary is ready. Detailed materials have not been cleared for sharing.",
        sourceIds: ["S2"],
      },
      {
        status: "documented",
        text: "The 20-minute slot is tentative. Its attendees and next-step criteria are not confirmed.",
        sourceIds: ["S3"],
      },
      {
        status: "hypothesis",
        text: "The approved one-pager may be enough to start a fit discussion, but it does not establish collaboration interest.",
        sourceIds: ["S1", "S2"],
      },
      {
        status: "unknown",
        text: "Who owns the follow-up decision, and what evidence would they require?",
        sourceIds: [],
      },
    ],
    agenda: [
      { minutes: 5, topic: "Confirm the partnering team's priorities and who owns the decision." },
      { minutes: 10, topic: "Discuss fit using the approved non-confidential summary." },
      { minutes: 5, topic: "Agree which materials, if any, should be reviewed next." },
    ],
    handoff: "The meeting owner reviews the source notes, confirms attendees, and approves any outreach or CRM entry. Nothing is sent or recorded automatically.",
  },
  reviewChecklist: [
    "Check each documented claim against the dated source excerpt.",
    "Keep the fit hypothesis separate from confirmed partner interest.",
    "Confirm the attendee list and sharing permissions before outreach.",
  ],
} as const satisfies RecipeWorkedExample;

const enterpriseApprovalExample = {
  kind: "synthetic",
  title: "Access request review",
  scenario: "Review a proposed assistant that checks requests for access to internal documents and drafts a routing note. A human reviewer decides whether to grant access.",
  sources: [
    {
      id: "S1", date: "2026-11-03", label: "Example intake procedure",
      excerpt: "A request needs a resource and a stated purpose. Only the designated reviewer can approve access.",
    },
    {
      id: "S2", date: "2026-11-04", label: "Synthetic request card",
      excerpt: "Resource: team handbook. Purpose: not supplied. Designated reviewer: not listed.",
    },
    {
      id: "S3", date: "2026-11-05", label: "Proposed task limits",
      excerpt: "Read only the request card and the intake procedure. Draft a routing note; do not update tickets or change permissions.",
    },
  ],
  output: {
    summary: "Status: incomplete. Ask for the missing purpose and keep the note in draft. Do not submit a ticket or grant access.",
    findings: [
      {
        status: "documented",
        text: "The request names a resource but gives no purpose, so it is incomplete.",
        sourceIds: ["S1", "S2"],
      },
      {
        status: "documented",
        text: "The proposed assistant is read-only. Approval belongs to the designated reviewer.",
        sourceIds: ["S1", "S3"],
      },
      {
        status: "hypothesis",
        text: "A draft routing note may help a reviewer spot incomplete requests sooner. This is not a measured result.",
        sourceIds: ["S1", "S3"],
      },
      {
        status: "unknown",
        text: "Who is authorized to review access to this resource?",
        sourceIds: [],
      },
    ],
    gates: [
      { title: "Check required inputs", rule: "If the resource or purpose is missing, return an incomplete draft. Do not route it for approval." },
      { title: "Confirm reviewer ownership", rule: "If no authorized reviewer is listed, flag the missing owner rather than guessing who can approve." },
      { title: "Stop before execution", rule: "Even when the request is complete, recommend a route only. Do not approve, send, write a ticket, or change permissions." },
    ],
    handoff: "A human reviewer confirms the purpose and their authority before making a decision in the existing system. This example runs no workflow and changes no access.",
  },
  reviewChecklist: [
    "A missing purpose produces an incomplete draft, not an approval.",
    "A complete request still waits for the designated human reviewer.",
    "No test case sends a message, writes a ticket, or changes permissions.",
  ],
} as const satisfies RecipeWorkedExample;

export function getRecipeWorkedExample(slug: string): RecipeWorkedExample | undefined {
  if (slug === "biotech-bd-meeting-prep-agent") return biotechMeetingExample;
  if (slug === "enterprise-workflow-architect-agent") return enterpriseApprovalExample;
}
