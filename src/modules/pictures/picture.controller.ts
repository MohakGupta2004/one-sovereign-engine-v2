import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import type { PipelineService } from '../documents/pipeline.service';
import { parseId } from '../extract/extract.schemas';
import type { PictureService, UploadedPicture } from './picture.service';
import { noFiles } from './pictures.errors';
import { pictureCaptionSchema, pictureOrderSchema } from './pictures.schemas';

export class PictureController {
  private pictureService: PictureService;
  private pipelineService: PipelineService;

  constructor(pictureService: PictureService, pipelineService: PipelineService) {
    this.pictureService = pictureService;
    this.pipelineService = pipelineService;
  }

  list = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.pictureService.list(caseId);
    res.json(result);
  };

  upload = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');

    const files: UploadedPicture[] = [];
    // req.files is missing when the request is not multipart.
    const uploaded = (req.files ?? []) as Express.Multer.File[];
    for (const file of uploaded) {
      files.push({ filename: file.originalname, bytes: file.buffer });
    }
    if (files.length === 0) throw noFiles();

    const result = await this.pictureService.upload(caseId, files);
    res.status(201).json(result);
  };

  reorder = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const body = parseBody(pictureOrderSchema, req.body);
    const result = await this.pictureService.reorder(caseId, body.pictureIds);
    res.json(result);
  };

  setCaption = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const pictureId = parseId(req.params.pictureId, 'pictureId');
    const body = parseBody(pictureCaptionSchema, req.body);
    const result = await this.pictureService.setCaption(caseId, pictureId, body.caption);
    res.json(result);
  };

  remove = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const pictureId = parseId(req.params.pictureId, 'pictureId');
    const result = await this.pictureService.remove(caseId, pictureId);
    res.json(result);
  };

  // Goes through the pipeline service for its one-run-per-case lock.
  extract = async (req: Request, res: Response) => {
    const caseId = parseId(req.params.caseId, 'caseId');
    const result = await this.pipelineService.findPictures(caseId);
    res.json(result);
  };
}
