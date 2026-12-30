# Rules for R8, which shrinks the release app (build.gradle, buildTypes).
#
# The app needs no rule of its own to work: Capacitor keeps its plugins (the
# bridge finds them by name), RevenueCat and Google's billing library bring
# theirs, and Android's build tools keep the screens named in the manifest.
# If a new plugin breaks in the shrunk app only, its rule goes here:
#   -keep class com.example.plugin.** { *; }
# The emulator check runs the shrunk app, so it shows there first.

# Crash reports stay readable: line numbers are kept, and Google Play turns
# the shortened names back with the map that travels inside the bundle.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
