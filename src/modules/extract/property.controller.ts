import type { Request, Response } from 'express';

import { parseBody } from '../../http/parse-body';
import { createPropertySchema, parseId, updatePropertySchema } from './extract.schemas';
import type { PropertyService } from './property.service';

// Handlers are arrow properties so `this` still works when Express calls them as plain functions.
// Express 5 sends thrown or rejected errors to the error handler, so no try/catch here.
export class PropertyController {
  private propertyService: PropertyService;

  constructor(propertyService: PropertyService) {
    this.propertyService = propertyService;
  }

  listProperties = async (req: Request, res: Response) => {
    const caseId = parseId(req.query.case_id, 'case_id');
    const rows = await this.propertyService.listProperties(caseId);
    res.json(rows);
  };

  getProperty = async (req: Request, res: Response) => {
    const propertyId = parseId(req.params.propertyId, 'propertyId');
    const row = await this.propertyService.getProperty(propertyId);
    res.json(row);
  };

  createProperty = async (req: Request, res: Response) => {
    const body = parseBody(createPropertySchema, req.body);
    const row = await this.propertyService.createProperty(body);
    res.status(201).json(row);
  };

  updateProperty = async (req: Request, res: Response) => {
    const propertyId = parseId(req.params.propertyId, 'propertyId');
    const body = parseBody(updatePropertySchema, req.body);
    const row = await this.propertyService.updateProperty(propertyId, body);
    res.json(row);
  };

  deleteProperty = async (req: Request, res: Response) => {
    const propertyId = parseId(req.params.propertyId, 'propertyId');
    await this.propertyService.deleteProperty(propertyId);
    res.status(204).end();
  };
}
