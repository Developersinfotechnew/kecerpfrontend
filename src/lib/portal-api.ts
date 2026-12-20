import { api } from '@/lib/api';

export type ClientUpdate = {
  _id: string;
  projectId: string;
  clientId: string;
  title: string;
  body: string;
  isPinned: boolean;
  postedBy: string;
  postedByName: string;
  createdAt: string;
};

export type ClientGalleryImage = {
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
};

export type ClientApproval = {
  _id: string;
  projectId: string;
  entity: string;
  amount: number;
  priority?: string;
  status: 'pending' | 'approved' | 'rejected';
  actions: Array<{ actorName: string; action: string; remark?: string; at: string }>;
  createdAt: string;
};

export const portalApi = {
  async updates(): Promise<ClientUpdate[]> {
    return api<ClientUpdate[]>('/client-portal/updates');
  },
  async postUpdate(body: { projectId: string; title: string; body: string; isPinned?: boolean }): Promise<ClientUpdate> {
    return api<ClientUpdate>('/client-portal/updates', { method: 'POST', body });
  },
  async gallery(): Promise<ClientGalleryImage[]> {
    return api<ClientGalleryImage[]>('/client-portal/gallery');
  },
  async uploadGallery(body: { projectId: string; date: string; caption: string; imageUrl: string; thumbnailUrl?: string }): Promise<ClientGalleryImage> {
    return api<ClientGalleryImage>('/client-portal/gallery', { method: 'POST', body });
  },
  async approvals(): Promise<ClientApproval[]> {
    return api<ClientApproval[]>('/client-portal/approvals');
  },
  async actOnApproval(id: string, action: 'approved' | 'rejected', remark?: string): Promise<ClientApproval> {
    return api<ClientApproval>(`/client-portal/approvals/${id}/act`, { method: 'POST', body: { action, remark } });
  },
};
