const express = require('express');
const multer = require('multer');
const path = require('path');
const {
  listDocvalidatorProfilesHandler,
  uploadDocvalidatorDocumentHandler,
  getDocvalidatorDocumentHandler,
  getDocvalidatorCriteriaHandler,
  createDocvalidatorRunHandler,
  getDocvalidatorRunHandler,
  cancelDocvalidatorRunHandler,
  askDocvalidatorRunHandler,
  previewDocvalidatorPackageHandler,
  createDocvalidatorCorrectionRunHandler,
  getDocvalidatorCorrectionRunHandler,
  cancelDocvalidatorCorrectionRunHandler,
  getDocvalidatorCorrectionReportHandler,
  exportDocvalidatorCorrectionDocumentHandler,
  patchDocvalidatorCorrectionItemHandler,
} = require('@librechat/api');
const { requireJwtAuth, checkBan, configMiddleware } = require('~/server/middleware');

const router = express.Router();

router.use(requireJwtAuth, checkBan, configMiddleware);

// ---------------------------------------------------------------------------
// Multer: memory storage — the bytes are proxied to DocValidator, not stored
// ---------------------------------------------------------------------------
const MAX_UPLOAD_SIZE = 50 * 1024 * 1024; // 50 MB, the service's own save_upload limit
const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx', '.pptx']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_SIZE, fields: 0, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_EXTENSIONS.has(ext)) {
      return cb(null, true);
    }
    cb(new Error('Only .pdf, .docx, .xlsx, and .pptx files can be validated'));
  },
});

/**
 * Validation profiles for the picker.
 * @route GET /api/docvalidator/profiles
 */
router.get('/profiles', listDocvalidatorProfilesHandler);

/**
 * Proxies one document to DocValidator under the user's identity.
 * @route POST /api/docvalidator/documents
 */
const uploadDocument = upload.single('file');
router.post(
  '/documents',
  (req, res, next) => {
    uploadDocument(req, res, (err) => {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'File is larger than 50 MB' });
      }
      if (err) {
        return res.status(400).json({ error: err.message });
      }
      next();
    });
  },
  uploadDocvalidatorDocumentHandler,
);

/**
 * Conversion status of a document.
 * @route GET /api/docvalidator/documents/:id
 */
router.get('/documents/:id', getDocvalidatorDocumentHandler);

/**
 * Criteria of a profile's group, for the view's criteria browser.
 * @route GET /api/docvalidator/criteria-groups/:id
 */
router.get('/criteria-groups/:id', getDocvalidatorCriteriaHandler);

/**
 * Starts a validation run.
 * @route POST /api/docvalidator/validation-runs
 */
router.post('/validation-runs', createDocvalidatorRunHandler);

/**
 * Previews a package: auto-detected roles per document and required-role coverage.
 * @route POST /api/docvalidator/validation-runs/package-preview
 */
router.post('/validation-runs/package-preview', previewDocvalidatorPackageHandler);

/**
 * Polls a validation run.
 * @route GET /api/docvalidator/validation-runs/:id
 */
router.get('/validation-runs/:id', getDocvalidatorRunHandler);

/**
 * Cancels a running validation.
 * @route POST /api/docvalidator/validation-runs/:id/cancel
 */
router.post('/validation-runs/:id/cancel', cancelDocvalidatorRunHandler);

/**
 * Asks a question about a run's package (the answer may take a while).
 * @route POST /api/docvalidator/validation-runs/:id/ask
 */
router.post('/validation-runs/:id/ask', askDocvalidatorRunHandler);

/**
 * Starts a correction run ("Исправление ошибок") over ready documents.
 * @route POST /api/docvalidator/correction-runs
 */
router.post('/correction-runs', createDocvalidatorCorrectionRunHandler);

/**
 * Polls a correction run: status, per-document progress and suggestions.
 * @route GET /api/docvalidator/correction-runs/:id
 */
router.get('/correction-runs/:id', getDocvalidatorCorrectionRunHandler);

/**
 * Cancels a running correction run.
 * @route POST /api/docvalidator/correction-runs/:id/cancel
 */
router.post('/correction-runs/:id/cancel', cancelDocvalidatorCorrectionRunHandler);

/**
 * The markdown summary of a finished correction run.
 * @route GET /api/docvalidator/correction-runs/:id/report
 */
router.get('/correction-runs/:id/report', getDocvalidatorCorrectionReportHandler);

/**
 * Downloads the fixed Markdown for one document (a file attachment, streamed).
 * @route GET /api/docvalidator/correction-runs/:id/documents/:docId/export
 */
router.get(
  '/correction-runs/:id/documents/:docId/export',
  exportDocvalidatorCorrectionDocumentHandler,
);

/**
 * Accepts or rejects one correction suggestion (note: not under /correction-runs).
 * @route PATCH /api/docvalidator/correction-items/:id
 */
router.patch('/correction-items/:id', patchDocvalidatorCorrectionItemHandler);

module.exports = router;
