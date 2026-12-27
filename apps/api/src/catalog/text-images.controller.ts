import { Controller, HttpCode, HttpStatus, Inject, Post } from '@nestjs/common';
import {
  addTextImageRequestSchema,
  imageUploadRequestSchema,
  imageUploadSchema,
  textImageSchema,
} from '@shop/contracts';
import type {
  AddTextImageRequest,
  ImageUpload,
  ImageUploadRequest,
  TextImage,
} from '@shop/contracts';

import { RequirePermission } from '../http/access.js';
import { ResponseSchema } from '../http/response-schema.js';
import { ValidBody } from '../http/validation.js';
import { TextImagesService } from './text-images.service.js';

/** Images staff put inside category and product texts (#636). */
@Controller('admin/text-images')
export class TextImagesController {
  constructor(@Inject(TextImagesService) private readonly service: TextImagesService) {}

  /** Nothing is created yet, so 200: the form is created by storage when it is used. */
  @Post('uploads')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('catalog:write')
  @ResponseSchema(imageUploadSchema)
  createUpload(
    @ValidBody(imageUploadRequestSchema) body: ImageUploadRequest,
  ): Promise<ImageUpload> {
    return this.service.createUpload(body);
  }

  @Post()
  @RequirePermission('catalog:write')
  @ResponseSchema(textImageSchema)
  add(@ValidBody(addTextImageRequestSchema) body: AddTextImageRequest): Promise<TextImage> {
    return this.service.add(body);
  }
}
