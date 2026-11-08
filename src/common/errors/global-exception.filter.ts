import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { Request, Response } from 'express';

interface ErrorResponse {
  statusCode: number;
  code: string;
  message: string;
  details: unknown[];
  path: string;
  timestamp: string;
  requestId: string;
}

interface HttpExceptionBody {
  code?: unknown;
  message?: unknown;
  details?: unknown;
}

const STATUS_CODES: Partial<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'BAD_REQUEST',
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHORIZED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'SERVICE_UNAVAILABLE',
};

@Catch()
@Injectable()
export class GlobalExceptionFilter {
  constructor(private readonly logger: PinoLogger) {
    this.logger.setContext(GlobalExceptionFilter.name);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<Request & { id?: string }>();
    const response = context.getResponse<Response>();
    const requestId = request.id ?? 'unknown';
    const path = request.originalUrl ?? request.url;

    if (!(exception instanceof HttpException)) {
      this.logger.error(
        { err: exception, requestId, path },
        'Unhandled request error',
      );
    }

    const body = this.createResponse(exception, path, requestId);
    response.status(body.statusCode).json(body);
  }

  private createResponse(
    exception: unknown,
    path: string,
    requestId: string,
  ): ErrorResponse {
    if (!(exception instanceof HttpException)) {
      return {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        code: 'INTERNAL_SERVER_ERROR',
        message: 'Internal server error',
        details: [],
        path,
        timestamp: new Date().toISOString(),
        requestId,
      };
    }

    const statusCode = exception.getStatus();
    const exceptionResponse = exception.getResponse();
    const exceptionBody =
      typeof exceptionResponse === 'object' && exceptionResponse !== null
        ? (exceptionResponse as HttpExceptionBody)
        : undefined;
    const validationMessages = Array.isArray(exceptionBody?.message)
      ? exceptionBody.message.filter(
          (message): message is string => typeof message === 'string',
        )
      : undefined;
    const isValidationError =
      statusCode === 400 && validationMessages !== undefined;

    return {
      statusCode,
      code: isValidationError
        ? 'VALIDATION_ERROR'
        : this.readCode(exceptionBody?.code, statusCode),
      message: isValidationError
        ? 'Request validation failed'
        : this.readMessage(exceptionBody?.message, exception.message),
      details: isValidationError
        ? validationMessages
        : this.readDetails(exceptionBody?.details),
      path,
      timestamp: new Date().toISOString(),
      requestId,
    };
  }

  private readCode(code: unknown, statusCode: number): string {
    return typeof code === 'string'
      ? code
      : (STATUS_CODES[statusCode] ?? 'HTTP_ERROR');
  }

  private readMessage(message: unknown, fallback: string): string {
    return typeof message === 'string' ? message : fallback;
  }

  private readDetails(details: unknown): unknown[] {
    return Array.isArray(details) ? details : [];
  }
}
