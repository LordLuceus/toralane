// The Projects page's search box: applied in the browser to the projects the page already holds.
// `list_projects` applies the same rule to its `text` (src/core/operations/projects.ts).

/** Every word of `text` is in the project's name or key, in any case. */
export function matchesProject(project: { key: string; name: string }, text: string | undefined): boolean {
  const name = project.name.toLowerCase();
  const key = project.key.toLowerCase();
  return (text ?? '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => name.includes(word) || key.includes(word));
}

export function showingProjects(shown: number, total: number, searching: boolean) {
  if (!searching) return `Showing all ${total} ${total === 1 ? 'project' : 'projects'}.`;
  return shown ? `Showing ${shown} of ${total} projects.` : 'No projects match.';
}
