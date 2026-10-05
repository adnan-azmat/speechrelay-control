// Page routes whose address carries an identifier. Visitor statistics record
// them shortened to these patterns (privacy policy, #313), and
// tests/analytics.test.ts fails if a dynamic page route is missing here.
export const IDENTIFIER_ROUTES = ["/dashboard/sessions/[sessionId]"] as const;
