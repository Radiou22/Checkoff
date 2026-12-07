import ts from 'typescript';

interface TransformResult {
  code: string;
  map: string | undefined;
}

/**
 * Compile les fichiers TypeScript des tests avec `tsc` plutôt qu'esbuild.
 * esbuild ignore `emitDecoratorMetadata` : sans ces métadonnées, Nest ne sait ni injecter les
 * dépendances ni retrouver les DTO Zod à valider. Les tests exécutent donc le même JavaScript
 * que le build de production.
 */
export function decoratorMetadata() {
  return {
    enforce: 'pre' as const,
    name: 'checkoff-decorator-metadata',
    transform(code: string, id: string): TransformResult | undefined {
      if (!id.endsWith('.ts') || id.includes('/node_modules/')) return undefined;
      const output = ts.transpileModule(code, {
        compilerOptions: {
          emitDecoratorMetadata: true,
          experimentalDecorators: true,
          inlineSources: true,
          module: ts.ModuleKind.ESNext,
          sourceMap: true,
          target: ts.ScriptTarget.ES2023,
          useDefineForClassFields: true,
        },
        fileName: id,
      });
      return { code: output.outputText, map: output.sourceMapText };
    },
  };
}
