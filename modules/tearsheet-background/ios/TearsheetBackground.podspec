Pod::Spec.new do |s|
  s.name           = 'TearsheetBackground'
  s.version        = '1.0.0'
  s.summary        = 'Background URLSession transfers (download, upload) for TEARSHEET Collector'
  s.description    = 'Own small module: background URLSession with a shared container, results kept as files in the App Group.'
  s.license        = 'UNLICENSED'
  s.author         = 'Studio Edge'
  s.homepage       = 'https://github.com/studio-edge/tearsheet-ios'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/studio-edge/tearsheet-ios.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
