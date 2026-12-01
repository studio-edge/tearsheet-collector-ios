# Adds a UI test target "ShareUITests" (sources in uitests/) to the generated Xcode project and to the shared scheme.
# Runs on the macOS runner after "expo prebuild" (the xcodeproj gem comes with CocoaPods).
require 'xcodeproj'

proj_path = Dir['ios/*.xcodeproj'].first or abort('no xcodeproj')
project = Xcodeproj::Project.open(proj_path)
app = project.targets.find { |t| t.product_type == 'com.apple.product-type.application' } or abort('no app target')
ui = project.new_target(:ui_test_bundle, 'ShareUITests', :ios, '16.4')
ui.add_dependency(app)
group = project.main_group.new_group('ShareUITests', '../uitests')
ref = group.new_file('ShareUITests.swift')
ui.add_file_references([ref])
ui.build_configurations.each do |c|
  c.build_settings['TEST_TARGET_NAME'] = app.name
  c.build_settings['PRODUCT_BUNDLE_IDENTIFIER'] = 'net.studioedge.tearsheet.collector.uitests'
  c.build_settings['GENERATE_INFOPLIST_FILE'] = 'YES'
  c.build_settings['SWIFT_VERSION'] = '5.0'
  c.build_settings['PRODUCT_NAME'] = '$(TARGET_NAME)'
  c.build_settings['MARKETING_VERSION'] = '1.0'
  c.build_settings['CURRENT_PROJECT_VERSION'] = '1'
  c.build_settings['CODE_SIGN_IDENTITY'] = '-'
end
project.save

scheme_file = File.join(Xcodeproj::XCScheme.shared_data_dir(proj_path), "#{app.name}.xcscheme")
scheme = Xcodeproj::XCScheme.new(scheme_file)
scheme.add_test_target(ui)
scheme.save!
puts "added ShareUITests to #{proj_path} and #{scheme_file}"
