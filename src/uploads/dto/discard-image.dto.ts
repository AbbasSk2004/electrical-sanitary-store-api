import { Transform } from 'class-transformer';

import { IsCloudinaryPublicId } from '../../common/validators/image.decorator';

/**
 * Discard an uploaded asset that was never saved.
 *
 * This exists for one narrow case: the browser uploads a file, then the write
 * that was supposed to record its URL fails. The asset is then referenced by
 * nothing and would sit in the provider's account forever. The client calls this
 * with the id the upload returned, best-effort, so the failure leaves no trace
 * anywhere rather than one orphan in the image host.
 *
 * It is not a general "delete any asset" endpoint: the id is validated to the
 * provider's key shape, and only a signed-in owner can reach it at all.
 */
export class DiscardImageDto {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsCloudinaryPublicId()
  publicId!: string;
}
