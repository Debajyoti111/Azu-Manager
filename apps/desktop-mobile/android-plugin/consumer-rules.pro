# Tauri finds plugin commands and callbacks by reflection.
-keep class app.azu.nativebridge.AzuNativePlugin { *; }
-keep class app.azu.nativebridge.*Args { *; }
-keep class app.azu.nativebridge.EntryArg { *; }
# ML Kit finds its registrars by class name from manifest metadata; full-mode R8 strips them and
# BarcodeScanning.getClient() then crashes with a null MlKitContext (seen in release builds only).
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_barcode_bundled.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_common.** { *; }
-keep class com.google.android.gms.internal.mlkit_common.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_digital_ink.** { *; }
-keep class com.google.firebase.components.** { *; }
# digital-ink-recognition brings in WorkManager, which starts with the app and creates its Room
# database and input mergers by reflection. Full-mode R8 drops their constructors, and the app
# then crashes before its first screen (seen in release builds only).
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class * extends androidx.work.InputMerger { <init>(); }
