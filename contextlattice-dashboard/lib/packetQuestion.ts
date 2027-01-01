const bytes = (text: string) => new TextEncoder().encode(text).length;

export function questionIssue(project: string, question: string): string {
  if (!project.trim() || /^(all|__all__)$/i.test(project.trim())) {
    return "Choose a single project for this question.";
  }
  if (bytes(project.trim()) > 120) return "Shorten the project name to 120 UTF-8 bytes.";
  if (!question.trim()) return "Enter a question.";
  if (bytes(question.trim()) > 1600) return "Shorten the question to 1,600 UTF-8 bytes.";
  return "";
}

export function packetFailure(error: unknown): string {
  switch (error) {
    case "query_shortened":
      return "The entire question did not fit. Shorten it and try again.";
    case "invalid_agent_packet_contract":
      return "The response could not be matched to this project and question.";
    case "project_or_query_too_long":
      return "Use up to 120 UTF-8 bytes for the project and 1,600 for the question.";
    default:
      return "Check your connection and gateway, then try the question again.";
  }
}
