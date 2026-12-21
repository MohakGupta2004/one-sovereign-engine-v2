import { AppError } from '../../errors/app-error';

export function conversationNotFound() {
  return new AppError(404, 'conversation_not_found', 'Conversation not found.');
}

export function intakeLocked() {
  return new AppError(409, 'intake_locked', 'This request was already reviewed.');
}
