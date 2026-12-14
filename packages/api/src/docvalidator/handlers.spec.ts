import type { Response } from 'express';
import { createDocvalidatorRunHandler } from './handlers';

describe('createDocvalidatorRunHandler', () => {
  it.each([null, { document_id: '42' }, { document_id: 0 }, { document_id: 1.5 }])(
    'rejects an invalid document entry before calling the upstream service (%p)',
    async (document) => {
      const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
      const req = {
        body: { profile_key: 'example', documents: [document] },
      };

      await createDocvalidatorRunHandler(
        req as unknown as Parameters<typeof createDocvalidatorRunHandler>[0],
        res as unknown as Response,
      );

      expect(res.status).toHaveBeenCalledWith(400);
    },
  );
});
