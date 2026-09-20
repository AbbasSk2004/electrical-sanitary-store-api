import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  FileTypeValidator,
  HttpCode,
  HttpStatus,
  MaxFileSizeValidator,
  ParseFilePipe,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import {
  ALLOWED_IMAGE_MIME_PATTERN,
  MAX_IMAGE_UPLOAD_BYTES,
} from '../common/constants/upload.constants';
import { ADMIN_UPLOAD_THROTTLE } from '../common/constants/throttle.constants';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { DiscardImageDto } from './dto/discard-image.dto';
import { ImageStorageService, StoredImage } from './image-storage.service';

/**
 * Image upload.
 *
 * One endpoint serves both product photos and the store logo, so the upload
 * rules are written once.
 *
 * Validation happens **before** anything reaches the provider:
 *   • `MaxFileSizeValidator` caps the body at 5 MB. That doubles as a
 *     denial-of-service guard — an unbounded multipart body is a cheap way to
 *     exhaust a small server's memory.
 *   • `FileTypeValidator` checks the actual content type of the upload and
 *     accepts only JPEG, PNG, WebP and AVIF. The file extension is never trusted.
 *
 * Nest buffers the file in memory, and the buffer is forwarded straight to the
 * provider: nothing is written to the server's disk, so there is no temp file to
 * clean up and no path-traversal surface to worry about.
 */
@ApiTags('Admin · Uploads')
@Controller('admin/uploads')
export class UploadsController {
  constructor(private readonly imageStorage: ImageStorageService) {}

  @Post('image')
  @UseInterceptors(FileInterceptor('file'))
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: ADMIN_UPLOAD_THROTTLE })
  @ApiConsumes('multipart/form-data')
  @ResponseMessage('Image uploaded successfully')
  @ApiOperation({ summary: 'Upload an image and receive its URL and provider id' })
  async uploadImage(
    @UploadedFile(
      new ParseFilePipe({
        errorHttpStatusCode: 400,
        validators: [
          new MaxFileSizeValidator({
            maxSize: MAX_IMAGE_UPLOAD_BYTES,
            message: 'The image must be 5 MB or smaller',
          }),
          new FileTypeValidator({
            fileType: ALLOWED_IMAGE_MIME_PATTERN,
          }),
        ],
      }),
    )
    file: Express.Multer.File,
  ): Promise<StoredImage> {
    try {
      return await this.imageStorage.upload(file.buffer);
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw error;
      }
      // The provider rejected the upload or is unreachable. A 502 is honest:
      // our request was fine, a dependency was not.
      throw new BadGatewayException(`The image could not be stored: ${(error as Error).message}`);
    }
  }

  /**
   * Best-effort removal of an asset the browser uploaded but could not save.
   *
   * Answers 200 even when the provider delete fails: the caller is already
   * handling a failure, and telling it that the cleanup also failed changes
   * nothing it can do. The provider logs the orphaned id instead.
   */
  @Post('image/discard')
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: ADMIN_UPLOAD_THROTTLE })
  @HttpCode(HttpStatus.OK)
  @ResponseMessage('Upload discarded')
  @ApiOperation({ summary: 'Delete an uploaded image that was never saved' })
  async discardImage(@Body() dto: DiscardImageDto): Promise<{ discarded: true }> {
    await this.imageStorage.delete(dto.publicId);
    return { discarded: true };
  }
}
