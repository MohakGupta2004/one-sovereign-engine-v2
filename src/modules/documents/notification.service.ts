import type { DocumentRepository } from './documents.repository';

const NOTIFICATION_LIMIT = 30;

export class NotificationService {
  private repository: DocumentRepository;

  constructor(repository: DocumentRepository) {
    this.repository = repository;
  }

  async list() {
    const unread = await this.repository.countUnreadNotifications();
    const items = await this.repository.listNotifications(NOTIFICATION_LIMIT);
    return { unread, items };
  }

  async markAllRead() {
    await this.repository.markNotificationsRead();
  }
}
