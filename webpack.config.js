import path from 'node:path';

export default {
  mode: 'production',
  target: 'node18',
  entry: './src/index.js',
  output: {
    path: path.join(import.meta.dirname ?? process.cwd(), 'dist'),
    filename: 'main.cjs',
  },
  // Keep stack traces in the extension error log readable
  optimization: { minimize: false },
  resolve: {
    // Use the JavaScript versions of native addons so that the package works on all platforms
    alias: {
      bufferutil: 'bufferutil/fallback.js',
      'utf-8-validate': 'utf-8-validate/fallback.js',
    },
  },
  module: {
    rules: [{ test: /\.xml$/, type: 'asset/source' }],
  },
};
