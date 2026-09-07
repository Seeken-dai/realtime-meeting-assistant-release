export type ProjectDocumentRequest = {
  projectId: string | null;
  generation: number;
};

export class ProjectDocumentRequestGate {
  private generation = 0;
  private projectId: string | null = null;

  begin(projectId: string | null): ProjectDocumentRequest {
    this.projectId = projectId;
    return { projectId, generation: ++this.generation };
  }

  isCurrent(request: ProjectDocumentRequest): boolean {
    return (
      request.generation === this.generation &&
      request.projectId === this.projectId
    );
  }
}
