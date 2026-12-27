import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import { parseId } from '../extract/extract.schemas';
import type { DocumentService } from './document.service';
import {
  createDocumentSchema,
  documentRequestsSchema,
  moveDocumentSchema,
  runPipelineSchema,
} from './documents.schemas';
import type { PipelineService } from './pipeline.service';

// Borrower handlers take the borrower id from the token (res.locals.userId), never from the body.
export class DocumentController {
  private documentService: DocumentService;
  private pipelineService: PipelineService;

  constructor(documentService: DocumentService, pipelineService: PipelineService) {
    this.documentService = documentService;
    this.pipelineService = pipelineService;
  }

  listForBorrower = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.documentService.listForBorrower(res.locals.userId, caseId);
    res.json(result);
  };

  createForBorrower = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(createDocumentSchema, req.body);
    const result = await this.documentService.createForBorrower(res.locals.userId, caseId, body);
    res.status(201).json(result);
  };

  completeForBorrower = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const documentId = parseId(req.params.documentId, 'documentId');
    const result = await this.documentService.completeForBorrower(
      res.locals.userId,
      caseId,
      documentId,
    );
    res.json(result);
  };

  listForBroker = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.documentService.listForBroker(caseId);
    res.json(result);
  };

  saveRequests = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(documentRequestsSchema, req.body);
    const result = await this.documentService.saveRequests(
      caseId,
      body.requests,
      body.customRequests,
    );
    res.json(result);
  };

  createForBroker = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(createDocumentSchema, req.body);
    const result = await this.documentService.createForBroker(caseId, body);
    res.status(201).json(result);
  };

  completeForBroker = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const documentId = parseId(req.params.documentId, 'documentId');
    const result = await this.documentService.completeForBroker(caseId, documentId);
    res.json(result);
  };

  move = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const documentId = parseId(req.params.documentId, 'documentId');
    const body = parseBody(moveDocumentSchema, req.body);
    const result = await this.documentService.move(caseId, documentId, body.type);
    res.json(result);
  };

  remove = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const documentId = parseId(req.params.documentId, 'documentId');
    await this.documentService.remove(caseId, documentId);
    res.status(204).end();
  };

  preview = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const documentId = parseId(req.params.documentId, 'documentId');
    const result = await this.documentService.preview(caseId, documentId);
    res.json(result);
  };

  runPipeline = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(runPipelineSchema, req.body);
    await this.pipelineService.start(caseId, body);
    res.status(202).json({ running: true });
  };
}
