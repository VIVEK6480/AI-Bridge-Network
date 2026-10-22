import json
from pathlib import Path
from ultralytics import YOLO

class DonationInferencePipeline:
    def __init__(self, model_path="yolov8n.pt"):
        print("Initializing Inference Pipeline...")
        self.model = YOLO(model_path)

    def run_inference_menu(self):
        base_dir = Path(__file__).resolve().parent.parent
        images_dir = base_dir / "images"
        output_json_path = base_dir / "task3_output.json"

        image_files = (
            list(images_dir.glob("*.jpg")) + 
            list(images_dir.glob("*.png")) + 
            list(images_dir.glob("*.jpeg")) + 
            list(images_dir.glob("*.webp"))
        )
        
        if not image_files:
            print(f"No images found in {images_dir}. Please place images there.")
            return

        while True:
            print("\n================== TASK 3: INFERENCE PIPELINE MENU ==================")
            for idx, img_path in enumerate(image_files):
                print(f"[{idx + 1}] Image: {img_path.name}")
            print("[0] Exit")
            
            try:
                choice = input("\nEnter the number of the image to run inference on: ")
            except KeyboardInterrupt:
                print("\nExiting program gracefully. Goodbye!")
                break
            
            if choice.strip() == '0':
                print("Exiting program. Thank you!")
                break
            
            try:
                img_idx = int(choice) - 1
                if 0 <= img_idx < len(image_files):
                    selected_img = image_files[img_idx]
                    print(f"\nRunning inference pipeline on: {selected_img.name}...")
                    
                    results = self.model(str(selected_img))
                    detected_counts = {}

                    for r in results:
                        for box in r.boxes:
                            cls_id = int(box.cls[0])
                            conf = float(box.conf[0]) * 100
                            class_name = self.model.names[cls_id]
                            
                            if class_name in detected_counts:
                                detected_counts[class_name]["estimated_quantity"] += 1
                                detected_counts[class_name]["confidence_score"] = round(conf, 1)
                            else:
                                detected_counts[class_name] = {
                                    "item_type": class_name,
                                    "estimated_quantity": 1,
                                    "confidence_score": round(conf, 1)
                                }

                    pipeline_output = {
                        "image_filename": selected_img.name,
                        "detected_items": list(detected_counts.values())
                    }
                    
                    # Print results nicely
                    print("\n================== PIPELINE OUTPUT ==================")
                    print(json.dumps(pipeline_output, indent=4))
                    
                    # Optional: Save output to a file
                    with open(output_json_path, "w") as f:
                        json.dump(pipeline_output, f, indent=4)
                    print(f"[Success] Results saved to {output_json_path}")
                    
                else:
                    print("[Error] Invalid choice! Please enter a valid number.")
            except ValueError:
                print("[Error] Please enter a valid number.")

if __name__ == "__main__":
    pipeline = DonationInferencePipeline()
    try:
        pipeline.run_inference_menu()
    except KeyboardInterrupt:
        print("\nProgram terminated safely. Goodbye!")