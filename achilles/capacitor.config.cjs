const config = {
  appId: 'com.achilles.trader',
  appName: 'ACHILLES',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    buildOptions: {
      releaseType: 'APK',
    },
  },
};

module.exports = config;
