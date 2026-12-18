import { api } from './api';

export interface ClientUpdate {
  _id: string;
  projectId: string;
  clientId: string;
  title: string;
  body: string;
  postedBy: string;
  postedByName: string;
  isPinned?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ClientGalleryImage {
  _id: string;
  projectId: string;
  clientId: string;
  date: string;
  caption: string;
  imageUrl: string;
  thumbnailUrl?: string;
  uploadedBy: string;
  uploadedByName: string;
  createdAt: string;
}

export interface ClientApproval {
  _id: string;
  workflowKey: string;
  entity: string;
  entityId: string;
  projectId: string;
  amount: number;
  priority?: 'High' | 'Medium' | 'Low';
  status: string;
  totalSteps: number;
  currentStep: number;
  requestedByEmail: string;
  awaitingUser?: string;
  actions: Array<{
    stepOrder: number;
    role: string;
    actorEmail: string;
    action: string;
    remark: string;
    at: string;
  }>;
  createdAt: string;
}

export const clientPortal = {
  async updates(params?: { projectId?: string }): Promise<ClientUpdate[]> {
    const qs = params?.projectId ? `?projectId=${encodeURIComponent(params.projectId)}` : '';
    return api<ClientUpdate[]>(`/client-portal/updates${qs}`);
  },

  async postUpdate(input: {
    projectId: string;
    title: string;
    body: string;
    isPinned?: boolean;
  }): Promise<ClientUpdate> {
    return api<ClientUpdate>('/client-portal/updates', {
      method: 'POST',
      body: input,
    });
  },

  async gallery(params?: { projectId?: string }): Promise<ClientGalleryImage[]> {
    const qs = params?.projectId ? `?projectId=${encodeURIComponent(params.projectId)}` : '';
    return api<ClientGalleryImage[]>(`/client-portal/gallery${qs}`);
  },

  async uploadGallery(input: {
    projectId: string;
    date: string;
    caption: string;
    imageUrl: string;
    thumbnailUrl?: string;
  }): Promise<ClientGalleryImage> {
    return api<ClientGalleryImage>('/client-portal/gallery', {
      method: 'POST',
      body: input,
    });
  },

  async deleteGalleryImage(id: string): Promise<void> {
    await api(`/client-portal/gallery/${id}`, { method: 'DELETE' });
  },

  async approvals(params?: { projectId?: string }): Promise<ClientApproval[]> {
    const qs = params?.projectId ? `?projectId=${encodeURIComponent(params.projectId)}` : '';
    return api<ClientApproval[]>(`/client-portal/approvals${qs}`);
  },

  async actOnApproval(id: string, action: 'approved' | 'rejected', remark?: string): Promise<ClientApproval> {
    return api<ClientApproval>(`/client-portal/approvals/${id}/act`, {
      method: 'POST',
      body: { action, remark },
    });
  },
};
