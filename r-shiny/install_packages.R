# install_packages.R — Dependencies for SNV Re-Class (R Shiny)
packages <- c(
  "shiny",
  "bslib",
  "httr2",
  "xml2",
  "jsonlite",
  "cachem",
  "DT",
  "openxlsx",
  "readr",
  "dplyr",
  "stringr",
  "tibble"
)

missing_packages <- packages[!(packages %in% installed.packages()[, "Package"])]
if (length(missing_packages) > 0) {
  install.packages(missing_packages, dependencies = TRUE)
}
message("Dependencies are ready. Run the app with: shiny::runApp('app.R')")
