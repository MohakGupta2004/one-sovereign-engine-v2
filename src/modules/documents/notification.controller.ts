import type { Request, Response } from 'express';

import type { NotificationService } from './notification.service';

export class NotificationController {
  private notificationService: NotificationService;

  constructor(notificationService: NotificationService) {
    this.notificationService = notificationService;
  }

  list = async (req: Request, res: Response) => {
    const result = await this.notificationService.list();
    res.json(result);
  };

  markAllRead = async (req: Request, res: Response) => {
    await this.notificationService.markAllRead();
    res.status(204).end();
  };
}
