/**
 * @file image-upload-lazy.ts
 * @brief File > Import > Image as Custom Shape… per tab, with the dialog's code (image-upload.ts) a lazy chunk:
 *        loaded on the first use, not with the editor.
 */
import type { Graph } from '@maxgraph/core';
import { reportLoadFailure } from '../core/load-failure';
import type { ImageUploadController } from './image-upload';
import { globalNotificationManager } from './notification';

/** The part of ImageUploadController a tab uses. */
export interface ImageUpload {
  openUploadDialog(): void;
  destroy(): void;
}

export function createImageUpload(graph: Graph): ImageUpload {
  let controller: Promise<ImageUploadController> | null = null;
  let destroyed = false;
  return {
    openUploadDialog(): void {
      controller ??= import('./image-upload').then((m) => new m.ImageUploadController(graph));
      controller.then(
        (c) => {
          if (!destroyed) c.openUploadDialog();
        },
        (error: unknown) => {
          controller = null;
          if (reportLoadFailure('error', 'ImageUpload', 'dialog failed to load', error)) {
            globalNotificationManager.error(`Image import: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      );
    },
    destroy(): void {
      destroyed = true;
      void controller?.then((c) => c.destroy(), () => undefined);
    },
  };
}
