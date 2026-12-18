import { handle } from 'hono/aws-lambda';
import { createAwsApiApp } from '../api-app.js';

type HonoLambdaHandler = ReturnType<typeof handle>;

let cachedHandler: Promise<HonoLambdaHandler> | null = null;

function getHandler(): Promise<HonoLambdaHandler> {
  cachedHandler ??= Promise.resolve().then(() => {
    const { app } = createAwsApiApp(process.env);
    return handle(app);
  });
  return cachedHandler;
}

export const handler = async (
  event: Parameters<HonoLambdaHandler>[0],
  context: Parameters<HonoLambdaHandler>[1]
) => {
  const lambdaHandler = await getHandler();
  return lambdaHandler(event, context);
};
